//! The ACP dialect: JSON-RPC lines in, deltas and JSON-RPC lines out.
//!
//! Verified against opencode 1.19.4 (the recordings in `fixtures/`). The bridge relies on:
//! `initialize`, then `session/new` (or `session/resume`, `session/load`, `session/fork`), then one
//! `session/prompt` per turn, answered when the turn ends; everything in between arrives as
//! `session/update`; permission is asked with `session/request_permission` (whether at all is the
//! agent's own configuration); `session/cancel` is a notification and the cancelled prompt still
//! gets its response. The model and the effort are the session's config options, set with
//! `session/set_config_option`; the effort one (category `thought_level`) appears only once the
//! model is set. A sub-agent (opencode's `task` tool, whose input names a `subagent_type`) works in
//! a session of its own that ACP does not report: only its call and its result are seen.

use std::collections::{HashMap, HashSet, VecDeque};

use qcc_plugin_sdk::json::str_field;
use qcc_plugin_sdk::jsonrpc::{Incoming, Peer, RpcError};
pub use qcc_plugin_sdk::stdio::Output;
use qcc_plugin_sdk::stdio::{self, LineBridge};
use qcc_plugin_sdk::types::*;
use qcc_plugin_sdk::{add_usage, base64, boundary_at, slash_command};
use serde_json::{Value, json};

use crate::models::{ModelTable, ModelTraits};

#[derive(Debug, Clone, Copy, PartialEq)]
enum Call {
    Initialize,
    NewSession,
    /// `session/resume` or `session/load`.
    Continue,
    Fork,
    SetModel,
    SetEffort,
    Prompt,
}

#[derive(Clone, Copy, PartialEq)]
enum Stream {
    Message,
    Thought,
}

impl Stream {
    fn key(self) -> ItemKey {
        ItemKey::Anonymous(match self {
            Self::Message => "assistant".into(),
            Self::Thought => "thought".into(),
        })
    }

    fn channel(self) -> TextChannel {
        match self {
            Self::Message => TextChannel::AgentMessage,
            Self::Thought => TextChannel::Reasoning,
        }
    }
}

/// ACP sends a tool call piecemeal: a bare `tool_call`, then updates adding the input, the
/// locations and the result.
#[derive(Default)]
struct Tool {
    kind: String,
    title: String,
    status: String,
    input: Value,
    path: Option<String>,
    output: Option<String>,
    exit_code: Option<i32>,
    opened: bool,
}

struct Approval {
    id: Value,
    tool: String,
    /// Option ids that mean "no".
    rejecting: Vec<String>,
    offered: Vec<String>,
}

#[derive(Debug, Default)]
pub struct Config {
    /// Names the agent in errors when its process dies.
    pub agent: &'static str,
    pub cwd: String,
    pub model: Option<String>,
    /// Set through the session's `thought_level` option, which the agent may offer only once it
    /// knows the model.
    pub effort: Option<String>,
    pub resume: Option<String>,
    /// Fork `resume` (a new session with all its conversation) instead of continuing it.
    pub fork: bool,
    pub mode: Option<PermissionMode>,
    pub context: Option<String>,
    /// Added to those of the agent's own configuration.
    pub mcp_servers: Vec<McpServer>,
    /// The prompt that makes the agent compact its context; `None`: it cannot.
    pub compact_command: Option<&'static str>,
    /// What the agent's model listing said of each model.
    pub models: ModelTable,
    /// The agent's versions whose major is below this count only the turn's last model request in
    /// a prompt's `usage`: the session's total is then read some other way, which the bridge asks
    /// for with [`Bridge::take_usage_read`].
    pub last_request_usage_before: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct Prompt {
    pub text: String,
    /// What qcc tells the agent along with it.
    pub notes: Vec<String>,
    pub attachments: Vec<Attachment>,
}

impl Prompt {
    /// Whether it is the agent's compact command, sent by qcc or typed by the user.
    fn compacts(&self, command: Option<&str>) -> bool {
        let (Some(command), Some((name, _))) = (command, slash_command(&self.text)) else {
            return false;
        };
        slash_command(command).is_some_and(|(compact, _)| compact == name)
    }
}

pub struct Bridge {
    agent: &'static str,
    peer: Peer<Call>,
    cwd: String,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<PermissionMode>,
    /// The session's options as the agent last listed them (`configOptions`).
    config_options: Value,
    /// The model or the effort is being set: prompts wait, so that none runs on the agent's
    /// defaults.
    configuring: bool,
    /// The session being continued, until the agent accepted or refused it.
    resume: Option<String>,
    fork: bool,
    /// The agent forks sessions: each turn ends at a point to fork from.
    can_fork: bool,
    /// The agent's session, once it is ready for prompts.
    session: Option<String>,
    /// `session/load` replays the old conversation as updates; they are not news.
    replaying: bool,
    /// Prompts not sent yet: the agent is not ready or another prompt is in flight.
    waiting: VecDeque<Prompt>,
    /// The agent said it takes image content in prompts.
    images: bool,
    in_flight: bool,
    turn_open: bool,
    /// The in-flight prompt was cancelled and settled; its response is to be ignored.
    cancelled: bool,
    stream: Option<Stream>,
    tools: HashMap<String, Tool>,
    closed: HashSet<String>,
    approvals: HashMap<String, Approval>,
    /// Tool calls the user refused: they settle as declined, not failed.
    refused: HashSet<String>,
    total: TokenUsage,
    context_window: Option<u64>,
    /// How much of the context the agent last said was taken. The usage of a prompt
    /// sums every request it made, so it cannot tell.
    context_used: Option<u64>,
    /// ACP has no system prompt, so qcc's session context (its skills, the project's other
    /// folders) goes in front of the first prompt of a fresh session; a continued session has it
    /// in its history already.
    context: Option<String>,
    /// qcc's MCP servers, added to the agent's own with every session request.
    mcp_servers: Vec<McpServer>,
    /// `mcpServers` as the agent takes them, once it said what it supports.
    mcp_param: Value,
    compact_command: Option<&'static str>,
    /// The running turn compacts the context: how full it was before, and is after once the agent
    /// says.
    compaction: Option<Compaction>,
    models: ModelTable,
    /// The session was created for this process, so its context starts empty.
    fresh: bool,
    /// The context window and how much of it was taken, as last reported.
    reported_context: (Option<u64>, Option<u64>),
    last_request_usage_before: Option<u64>,
    /// This agent's prompt `usage` is its last request's, not the turn's.
    last_request_usage: bool,
    /// The last usage a prompt reported.
    last: TokenUsage,
    /// A turn ended; what the session spent should be read.
    usage_read_wanted: bool,
}

const NOTHING: TokenUsage =
    TokenUsage { input_tokens: 0, output_tokens: 0, cached_input_tokens: None };

fn first_str<'a>(value: &'a Value, names: &[&str]) -> Option<&'a str> {
    names.iter().find_map(|name| value.get(*name).and_then(Value::as_str))
}

/// A positive whole number of lines; agents send them as numbers or, at times, strings.
fn line_number(input: &Value, name: &str) -> Option<u32> {
    let value = input.get(name)?;
    let number = value.as_u64().or_else(|| value.as_str()?.trim().parse().ok())?;
    u32::try_from(number).ok().filter(|number| *number > 0)
}

impl Tool {
    /// Fold a `tool_call`, a `tool_call_update` or a permission request's `toolCall`.
    fn merge(&mut self, update: &Value) {
        for (field, slot) in
            [("kind", &mut self.kind), ("title", &mut self.title), ("status", &mut self.status)]
        {
            if let Some(value) = update.get(field).and_then(Value::as_str) {
                *slot = value.to_owned();
            }
        }
        if let Some(input) = update.get("rawInput").filter(|input| !is_empty(input)) {
            // Updates repeat the input with different detail; keep every field seen.
            match (&mut self.input, input) {
                (Value::Object(known), Value::Object(new)) => known.extend(new.clone()),
                _ => self.input = input.clone(),
            }
        }
        let location = update["locations"].get(0).and_then(|location| location.get("path"));
        if let Some(path) = location.and_then(Value::as_str) {
            self.path = Some(path.to_owned());
        }
        let text: Vec<&str> = update["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|entry| entry["content"].get("text").and_then(Value::as_str))
            .collect();
        let raw = &update["rawOutput"];
        if !text.is_empty() {
            self.output = Some(text.join("\n"));
        } else if let Some(output) = raw.get("output").and_then(Value::as_str) {
            self.output = Some(output.to_owned());
        }
        if let Some(code) = [raw, &raw["metadata"]].into_iter().find_map(exit_code) {
            self.exit_code = Some(code);
        }
    }

    fn has_details(&self) -> bool {
        !is_empty(&self.input) || self.path.is_some() || self.status != "pending"
    }

    fn shape(&self) -> ItemShape {
        if let Some(todos) = todos(&self.input) {
            return ItemShape::Todos(todos);
        }
        let path = || {
            self.path
                .clone()
                .or_else(|| {
                    first_str(&self.input, &["filePath", "filepath", "path"]).map(str::to_owned)
                })
                .unwrap_or_else(|| self.title.clone())
        };
        match self.kind.as_str() {
            "edit" | "delete" | "move" => ItemShape::FileChange(FileChangeItem {
                path: path(),
                diff: first_str(&self.input, &["diff"]).map(str::to_owned),
            }),
            // opencode's read tool counts `offset` from 1.
            "read" => ItemShape::FileRead(FileReadItem {
                path: path(),
                start_line: line_number(&self.input, "offset"),
                line_count: line_number(&self.input, "limit"),
            }),
            "execute" => ItemShape::Command(CommandItem {
                command: first_str(&self.input, &["command"]).unwrap_or(&self.title).to_owned(),
                cwd: first_str(&self.input, &["cwd", "workdir"]).map(str::to_owned),
                output: self.output.clone(),
                exit_code: self.exit_code,
            }),
            "search" => ItemShape::Search(
                first_str(&self.input, &["pattern", "query"]).unwrap_or(&self.title).to_owned(),
            ),
            _ => ItemShape::Tool(ToolItem {
                subagent: first_str(&self.input, &["subagent_type"]).map(|kind| Subagent {
                    duration_ms: None,
                    tokens: None,
                    tool_uses: None,
                    description: first_str(&self.input, &["description"])
                        .unwrap_or(&self.title)
                        .to_owned(),
                    kind: Some(kind.to_owned()),
                    prompt: first_str(&self.input, &["prompt"]).map(str::to_owned),
                    wait: None,
                }),
                name: self.title.clone(),
                input: self.input.to_string(),
                output: self.output.clone(),
                mcp_server: None,
                skill: None,
            }),
        }
    }
}

/// A command's exit code under the names agents give it.
fn exit_code(output: &Value) -> Option<i32> {
    ["exit", "exitCode", "exit_code"]
        .iter()
        .find_map(|name| output.get(*name)?.as_i64())
        .and_then(|code| i32::try_from(code).ok())
}

fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

impl Bridge {
    /// A bridge for a new agent process, and the handshake to send it.
    pub fn new(config: Config) -> (Self, Output) {
        let Config {
            agent,
            cwd,
            model,
            effort,
            resume,
            fork,
            mode,
            context,
            mcp_servers,
            compact_command,
            models,
            last_request_usage_before,
        } = config;
        let mut bridge = Self {
            agent,
            peer: Peer::default(),
            cwd,
            model,
            effort,
            mode,
            config_options: json!([]),
            configuring: false,
            resume,
            fork,
            can_fork: false,
            session: None,
            replaying: false,
            waiting: VecDeque::new(),
            images: false,
            in_flight: false,
            turn_open: false,
            cancelled: false,
            stream: None,
            tools: HashMap::new(),
            closed: HashSet::new(),
            approvals: HashMap::new(),
            refused: HashSet::new(),
            total: TokenUsage { input_tokens: 0, output_tokens: 0, cached_input_tokens: None },
            context_window: None,
            context_used: None,
            context,
            mcp_servers,
            mcp_param: json!([]),
            compact_command,
            compaction: None,
            models,
            fresh: false,
            reported_context: (None, None),
            last_request_usage_before,
            last_request_usage: false,
            last: NOTHING,
            usage_read_wanted: false,
        };
        let initialize = bridge.peer.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                // The agent works on the thread's directory itself; we lend it nothing.
                "clientCapabilities": {
                    "fs": {"readTextFile": false, "writeTextFile": false},
                    "terminal": false,
                },
                "clientInfo": {"name": "qcc", "version": env!("CARGO_PKG_VERSION")},
            }),
            Call::Initialize,
        );
        (bridge, Output { writes: vec![initialize], ..Output::default() })
    }

    #[cfg(test)]
    pub fn prompt(&mut self, text: &str) -> Output {
        self.prompt_with(Prompt { text: text.to_owned(), ..Prompt::default() })
    }

    /// Compacting is a prompt of the agent's own command, queued like any other; the turn it runs
    /// reports `context-compacted` when it ends well.
    pub fn compact(&mut self) -> Output {
        let text = self.compact_command.unwrap_or_default().to_owned();
        self.prompt_with(Prompt { text, ..Prompt::default() })
    }

    /// Queued until the agent can take it. How images go depends on the agent and its model,
    /// which the agent says only during the handshake.
    pub fn prompt_with(&mut self, prompt: Prompt) -> Output {
        self.waiting.push_back(prompt);
        let mut output = Output::default();
        self.send_next_prompt(&mut output);
        output
    }

    fn send_next_prompt(&mut self, output: &mut Output) {
        if self.session.is_none() || self.in_flight || self.configuring {
            return;
        }
        let (Some(next), Some(session)) = (self.waiting.pop_front(), &self.session) else {
            return;
        };
        // A model that cannot look at images is told where they are, as an agent that cannot is.
        let pictures = self.images && self.model_traits().images != Some(false);
        let message = qcc_plugin_sdk::message(&next.text, &next.notes, &next.attachments, pictures);
        let compacts = next.compacts(self.compact_command);
        let mut prompt = Vec::new();
        // The session context is for the conversation; it waits for the prompt after.
        if !compacts && let Some(context) = self.context.take() {
            prompt.push(json!({"type": "text", "text": context}));
        }
        for image in &message.images {
            let Some(data) = &image.data else { continue };
            prompt.push(json!({"type": "image", "mimeType": image.mime, "data": base64(data)}));
        }
        let text = json!({"type": "text", "text": message.text});
        // An agent runs a slash command only from a prompt that starts with it
        // (opencode looks at the first block), so the command goes first.
        if slash_command(&next.text).is_some() {
            prompt.insert(0, text);
        } else {
            prompt.push(text);
        }
        output.writes.push(self.peer.request(
            "session/prompt",
            json!({"sessionId": session, "prompt": prompt}),
            Call::Prompt,
        ));
        self.in_flight = true;
        self.turn_open = true;
        self.compaction = compacts.then_some(Compaction {
            automatic: false,
            tokens_before: self.context_used,
            tokens_after: None,
        });
        output.deltas.push(Delta::TurnOpen);
    }

    /// The model the session runs: as the agent last listed its options, or as asked for.
    fn current_model(&self) -> Option<&str> {
        let option = self
            .config_options
            .as_array()
            .into_iter()
            .flatten()
            .find(|option| str_field(option, "category") == "model");
        option
            .and_then(|option| option.get("currentValue"))
            .and_then(Value::as_str)
            .or(self.model.as_deref())
    }

    fn report_usage(&mut self, last: TokenUsage, deltas: &mut Vec<Delta>) {
        self.reported_context = (self.context_window, self.context_used);
        deltas.push(Delta::Usage(UsageSnapshot {
            total: self.total,
            last,
            model_context_window: self.context_window,
            context_used: self.context_used,
        }));
    }

    fn model_traits(&self) -> ModelTraits {
        let Some(model) = self.current_model() else { return ModelTraits::default() };
        self.models.borrow().get(model).copied().unwrap_or_default()
    }

    /// Once the model is settled: its context window, until the agent tells it itself. A fresh
    /// session reports it at once, so the context can be shown before the first turn ends.
    fn learn_context_window(&mut self, deltas: &mut Vec<Delta>) {
        if self.context_window.is_some() {
            return;
        }
        let Some(window) = self.model_traits().context_window else { return };
        self.context_window = Some(window);
        if self.fresh {
            self.report_usage(NOTHING, deltas);
        }
    }

    /// Interrupt the running turn. The turn is settled right here; what the agent
    /// still says about it, up to the prompt's response, is ignored.
    pub fn interrupt(&mut self) -> Output {
        let mut output = Output::default();
        let (true, Some(session)) = (self.turn_open, &self.session) else {
            return output;
        };
        output.writes.push(self.peer.notify("session/cancel", json!({"sessionId": session})));
        // The protocol wants every pending permission request answered as cancelled.
        for (_, approval) in self.approvals.drain() {
            let cancelled = json!({"outcome": {"outcome": "cancelled"}});
            output.writes.push(self.peer.respond(&approval.id, cancelled));
        }
        self.cancelled = true;
        self.settle(TurnStatus::Interrupted, None, &mut output.deltas);
        output
    }

    pub fn resolve(
        &mut self,
        request_id: &str,
        resolution: &InteractionResolution,
    ) -> Result<Output, String> {
        let approval = self
            .approvals
            .remove(request_id)
            .ok_or_else(|| format!("no permission request {request_id:?} is pending"))?;
        let outcome = match resolution {
            InteractionResolution::Selected(option) if approval.offered.contains(option) => {
                if approval.rejecting.contains(option) {
                    self.refused.insert(approval.tool.clone());
                }
                json!({"outcome": "selected", "optionId": option})
            }
            _ => {
                self.refused.insert(approval.tool.clone());
                json!({"outcome": "cancelled"})
            }
        };
        let response = self.peer.respond(&approval.id, json!({"outcome": outcome}));
        Ok(Output { writes: vec![response], ..Output::default() })
    }

    /// The session to read the spending of, once per ended turn of an agent whose prompts report
    /// only their last request.
    pub fn take_usage_read(&mut self) -> Option<String> {
        if !std::mem::take(&mut self.usage_read_wanted) {
            return None;
        }
        self.session.clone()
    }

    /// What the whole session spent, as read; `None` when it could not be, and the last request's
    /// usage counts instead, which is less than the turn spent but better than nothing.
    pub fn session_usage(&mut self, total: Option<TokenUsage>) -> Vec<Delta> {
        match total {
            Some(total) => self.total = total,
            None => add_usage(&mut self.total, &self.last),
        }
        let mut deltas = Vec::new();
        self.report_usage(self.last, &mut deltas);
        deltas
    }

    pub fn stopped(&mut self) -> Vec<Delta> {
        stdio::stopped(std::mem::take(&mut self.turn_open))
    }

    fn response(&mut self, call: Call, result: Result<Value, RpcError>, output: &mut Output) {
        match (call, result) {
            (Call::Initialize, Ok(result)) => {
                let capabilities = &result["agentCapabilities"];
                let can_resume = capabilities["sessionCapabilities"].get("resume").is_some();
                let can_load = capabilities["loadSession"].as_bool().unwrap_or(false);
                self.can_fork = capabilities["sessionCapabilities"].get("fork").is_some();
                let http = capabilities["mcpCapabilities"]["http"].as_bool().unwrap_or(false);
                self.images =
                    capabilities["promptCapabilities"]["image"].as_bool().unwrap_or(false);
                let major = str_field(&result["agentInfo"], "version")
                    .split('.')
                    .next()
                    .and_then(|major| major.parse::<u64>().ok());
                self.last_request_usage = matches!(
                    (major, self.last_request_usage_before),
                    (Some(major), Some(before)) if major < before
                );
                self.mcp_param = self.session_mcp_servers(http, &mut output.deltas);
                let request = match &self.resume {
                    Some(session) if self.fork => {
                        if !self.can_fork {
                            let reason = format!("{} cannot fork a session", self.agent);
                            output.deltas.push(Delta::ProviderError(reason.clone()));
                            output.deltas.push(Delta::SessionEnded(Some(reason)));
                            output.fatal = true;
                            return;
                        }
                        let params = json!({"sessionId": session, "cwd": self.cwd, "mcpServers": self.mcp_param});
                        self.peer.request("session/fork", params, Call::Fork)
                    }
                    Some(session) if can_resume || can_load => {
                        // `resume` picks the session up silently; `load` replays it.
                        self.replaying = !can_resume;
                        let method = if can_resume { "session/resume" } else { "session/load" };
                        let params = json!({"sessionId": session, "cwd": self.cwd, "mcpServers": self.mcp_param});
                        self.peer.request(method, params, Call::Continue)
                    }
                    Some(_) => {
                        let warning = "the agent cannot continue sessions; starting a new one";
                        output.deltas.push(Delta::ProviderWarning(warning.into()));
                        self.new_session()
                    }
                    None => self.new_session(),
                };
                output.writes.push(request);
            }
            (Call::NewSession, Ok(result)) => {
                self.remember_options(&result);
                self.fresh = true;
                let session = str_field(&result, "sessionId").to_owned();
                output.deltas.push(Delta::SessionIdentity(session.clone()));
                self.session_ready(session, output);
            }
            (Call::Continue, Ok(result)) => {
                self.remember_options(&result);
                self.replaying = false;
                self.context = None;
                let session = self.resume.take().unwrap_or_default();
                self.session_ready(session, output);
            }
            (Call::Fork, Ok(result)) => {
                self.remember_options(&result);
                // The fork has the conversation already: what qcc tells a fresh
                // session went with it.
                self.context = None;
                self.resume = None;
                let session = str_field(&result, "sessionId").to_owned();
                output.deltas.push(Delta::SessionIdentity(session.clone()));
                self.session_ready(session, output);
            }
            (Call::Continue, Err(error)) => {
                // The old session is gone on the agent's side; the user has to know a fresh one
                // loses the context.
                self.replaying = false;
                self.resume = None;
                output.deltas.push(Delta::ProviderWarning(format!(
                    "could not continue the previous session ({}); starting a new one",
                    error.message
                )));
                output.writes.push(self.new_session());
            }
            // A fork that failed must not quietly become a conversation of its own.
            (Call::Initialize | Call::NewSession | Call::Fork, Err(error)) => {
                let reason = format!("the agent refused to start a session: {}", error.message);
                output.deltas.push(Delta::ProviderError(reason.clone()));
                output.deltas.push(Delta::SessionEnded(Some(reason)));
                output.fatal = true;
            }
            (Call::SetModel, result) => {
                match result {
                    Ok(result) => self.remember_options(&result),
                    Err(error) => output.deltas.push(Delta::ProviderWarning(format!(
                        "could not select the model: {}",
                        error.message
                    ))),
                }
                self.learn_context_window(&mut output.deltas);
                // Even on the old model the effort is worth setting if the agent offers it.
                self.configuring = self.set_effort(output);
                self.send_next_prompt(output);
            }
            (Call::SetEffort, result) => {
                match result {
                    Ok(result) => self.remember_options(&result),
                    Err(error) => output.deltas.push(Delta::ProviderWarning(format!(
                        "could not set the effort: {}",
                        error.message
                    ))),
                }
                self.configuring = false;
                self.send_next_prompt(output);
            }
            (Call::Prompt, result) => {
                self.in_flight = false;
                if std::mem::take(&mut self.cancelled) {
                    // Settled when it was cancelled.
                } else {
                    self.prompt_finished(result, &mut output.deltas);
                }
                self.send_next_prompt(output);
            }
        }
    }

    /// `mcpServers` for the session requests. An agent that does not say it takes
    /// HTTP servers gets only the stdio ones, which every ACP agent must take.
    fn session_mcp_servers(&self, http: bool, deltas: &mut Vec<Delta>) -> Value {
        let pairs = |pairs: &[(String, String)]| -> Vec<Value> {
            pairs.iter().map(|(name, value)| json!({"name": name, "value": value})).collect()
        };
        let mut servers = Vec::new();
        for server in &self.mcp_servers {
            match &server.transport {
                McpTransport::Stdio(stdio) => servers.push(json!({
                    "name": server.name,
                    "command": stdio.command,
                    "args": stdio.args,
                    "env": pairs(&stdio.env),
                })),
                McpTransport::Http(http_server) if http => servers.push(json!({
                    "type": "http",
                    "name": server.name,
                    "url": http_server.url,
                    "headers": pairs(&http_server.headers),
                })),
                McpTransport::Http(_) => deltas.push(Delta::ProviderWarning(format!(
                    "the agent does not take HTTP MCP servers; {} is left out",
                    server.name
                ))),
            }
        }
        Value::Array(servers)
    }

    fn new_session(&mut self) -> String {
        self.peer.request(
            "session/new",
            json!({"cwd": self.cwd, "mcpServers": self.mcp_param}),
            Call::NewSession,
        )
    }

    /// The model goes first: an agent may offer effort levels only for the model it has.
    fn session_ready(&mut self, session: String, output: &mut Output) {
        self.configuring = if let Some(model) = &self.model {
            output.writes.push(self.peer.request(
                "session/set_config_option",
                json!({"sessionId": session, "configId": "model", "value": model}),
                Call::SetModel,
            ));
            true
        } else {
            false
        };
        self.session = Some(session);
        if !self.configuring {
            self.learn_context_window(&mut output.deltas);
            self.configuring = self.set_effort(output);
        }
        self.send_next_prompt(output);
    }

    /// Asks for the chosen effort through the session's `thought_level` option. Whether a request
    /// went out.
    fn set_effort(&mut self, output: &mut Output) -> bool {
        let (Some(effort), Some(session)) = (&self.effort, &self.session) else { return false };
        let option = self.config_options.as_array().into_iter().flatten().find(|option| {
            str_field(option, "category") == "thought_level"
                && str_field(option, "type") == "select"
        });
        let Some(option) = option else {
            output.deltas.push(Delta::ProviderWarning(format!(
                "the agent offers no effort levels for this model; effort {effort} is not applied"
            )));
            return false;
        };
        if !select_values(&option["options"]).contains(&effort.as_str()) {
            output.deltas.push(Delta::ProviderWarning(format!(
                "the agent does not offer effort {effort} for this model; it keeps its own"
            )));
            return false;
        }
        let params =
            json!({"sessionId": session, "configId": str_field(option, "id"), "value": effort});
        output.writes.push(self.peer.request("session/set_config_option", params, Call::SetEffort));
        true
    }

    /// The agent sends the whole list with every change: the last one is what holds.
    fn remember_options(&mut self, result: &Value) {
        if let Some(options) = result.get("configOptions").filter(|options| options.is_array()) {
            self.config_options = options.clone();
        }
    }

    fn prompt_finished(&mut self, result: Result<Value, RpcError>, deltas: &mut Vec<Delta>) {
        let result = match result {
            Ok(result) => result,
            Err(error) => return self.settle(TurnStatus::Failed, Some(error.message), deltas),
        };
        // The answer is complete; close it before the turn's bookkeeping.
        if let Some(stream) = self.stream.take() {
            deltas.push(Delta::ItemTextClose(TextClose {
                parent: None,
                key: stream.key(),
                channel: stream.channel(),
                text: None,
            }));
        }
        if let Some(usage) = result.get("usage") {
            let last = prompt_usage(usage);
            self.last = last;
            if self.last_request_usage {
                // The total waits for the read of the whole session.
                self.usage_read_wanted = true;
            } else {
                // ACP reports per prompt; the session total is ours to keep.
                add_usage(&mut self.total, &last);
            }
            self.report_usage(last, deltas);
        } else if self.reported_context != (self.context_window, self.context_used) {
            // A prompt that spent nothing worth telling (opencode's `/compact`) may still have
            // changed the context.
            self.report_usage(NOTHING, deltas);
        }
        match str_field(&result, "stopReason") {
            "end_turn" | "" => {
                if let Some(compaction) = self.compaction.take() {
                    deltas.push(Delta::ContextCompacted(compaction));
                }
                self.settle(TurnStatus::Completed, None, deltas);
            }
            "cancelled" => self.settle(TurnStatus::Interrupted, None, deltas),
            reason => self.settle(
                TurnStatus::Failed,
                Some(format!("the agent stopped: {reason}")),
                deltas,
            ),
        }
    }

    fn settle(&mut self, status: TurnStatus, error: Option<String>, deltas: &mut Vec<Delta>) {
        self.stream = None;
        self.compaction = None;
        self.tools.clear();
        self.closed.clear();
        self.approvals.clear();
        self.refused.clear();
        if std::mem::take(&mut self.turn_open) {
            // A fork takes the whole session, so the point is the session itself.
            let point = self.session.clone().filter(|_| self.can_fork);
            deltas.push(boundary_at(status, error, point));
        }
    }

    fn update(&mut self, update: &Value, deltas: &mut Vec<Delta>) {
        if str_field(update, "sessionUpdate") == "config_option_update" {
            self.remember_options(update);
            return;
        }
        // Outside a turn there is only replayed history and the tail of a cancelled
        // prompt.
        if self.replaying || !self.turn_open {
            return;
        }
        match str_field(update, "sessionUpdate") {
            "agent_message_chunk" => self.chunk(Stream::Message, update, deltas),
            "agent_thought_chunk" => self.chunk(Stream::Thought, update, deltas),
            "tool_call" | "tool_call_update" => self.tool_update(update, deltas),
            "plan" => {
                // Each update is the whole plan: a new snapshot item every time. The
                // core ends the text stream above it; so do we.
                self.stream = None;
                deltas.push(Delta::ItemClose(ItemClose {
                    parent: None,
                    key: ItemKey::Anonymous("plan".into()),
                    shape: ItemShape::Todos(plan_entries(&update["entries"])),
                    status: ItemStatus::Completed,
                }));
            }
            "usage_update" => {
                if let Some(size) = update.get("size").and_then(Value::as_u64) {
                    self.context_window = Some(size);
                }
                if let Some(used) = update.get("used").and_then(Value::as_u64) {
                    self.context_used = Some(used);
                    if let Some(compaction) = &mut self.compaction {
                        compaction.tokens_after = Some(used);
                    }
                }
            }
            // Catalogues and echoes the timeline has no use for.
            "available_commands_update"
            | "current_mode_update"
            | "session_info_update"
            | "user_message_chunk" => {}
            _ => deltas.push(Delta::Unhandled(update.to_string())),
        }
    }

    fn chunk(&mut self, stream: Stream, update: &Value, deltas: &mut Vec<Delta>) {
        let text = str_field(&update["content"], "text");
        if text.is_empty() {
            return;
        }
        // The agent switches between thinking and answering without saying so.
        if let Some(previous) = self.stream.filter(|previous| *previous != stream) {
            deltas.push(Delta::ItemTextClose(TextClose {
                parent: None,
                key: previous.key(),
                channel: previous.channel(),
                text: None,
            }));
        }
        self.stream = Some(stream);
        deltas.push(Delta::ItemTextDelta(TextDelta {
            parent: None,
            key: stream.key(),
            channel: stream.channel(),
            text: text.to_owned(),
        }));
    }

    fn tool_update(&mut self, update: &Value, deltas: &mut Vec<Delta>) {
        let id = str_field(update, "toolCallId").to_owned();
        if id.is_empty() || self.closed.contains(&id) {
            return;
        }
        let tool = self.tools.entry(id.clone()).or_default();
        tool.merge(update);
        let key = ItemKey::Provider(id.clone());
        let status = match tool.status.as_str() {
            "completed" => Some(ItemStatus::Completed),
            "failed" if self.refused.contains(&id) => Some(ItemStatus::Declined),
            "failed" => Some(ItemStatus::Failed),
            _ => None,
        };
        match status {
            Some(status) => {
                deltas.push(Delta::ItemClose(ItemClose {
                    parent: None,
                    key,
                    shape: tool.shape(),
                    status,
                }));
                self.tools.remove(&id);
                self.closed.insert(id);
            }
            None if !tool.opened && tool.has_details() => {
                tool.opened = true;
                // The core ends the text stream above a tool call; so do we.
                self.stream = None;
                deltas.push(Delta::ItemOpen(ItemOpen { parent: None, key, shape: tool.shape() }));
            }
            None => {}
        }
    }

    fn permission(&mut self, id: Value, params: &Value, output: &mut Output) {
        if !self.turn_open {
            let cancelled = json!({"outcome": {"outcome": "cancelled"}});
            output.writes.push(self.peer.respond(&id, cancelled));
            return;
        }
        let call = &params["toolCall"];
        let tool_id = str_field(call, "toolCallId").to_owned();
        // The request often knows more about the call than the updates so far did.
        let tool = self.tools.entry(tool_id.clone()).or_default();
        tool.merge(call);
        if !tool.opened {
            tool.opened = true;
            self.stream = None;
            output.deltas.push(Delta::ItemOpen(ItemOpen {
                parent: None,
                key: ItemKey::Provider(tool_id.clone()),
                shape: tool.shape(),
            }));
        }

        // Full answers for the user: whatever the agent's rules still ask about is allowed.
        let approved = self.mode == Some(PermissionMode::Full);
        let allow = ["allow_once", "allow_always"].iter().find_map(|kind| {
            params["options"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|offered| str_field(offered, "kind") == *kind)
                .map(|offered| str_field(offered, "optionId").to_owned())
        });
        if let (true, Some(option)) = (approved, allow) {
            let outcome = json!({"outcome": {"outcome": "selected", "optionId": option}});
            output.writes.push(self.peer.respond(&id, outcome));
            return;
        }

        let mut options = Vec::new();
        let mut rejecting = Vec::new();
        for offered in params["options"].as_array().into_iter().flatten() {
            let option_id = str_field(offered, "optionId").to_owned();
            let kind = match str_field(offered, "kind") {
                "allow_once" | "allow_always" => OptionKind::Allow,
                "reject_once" | "reject_always" => {
                    rejecting.push(option_id.clone());
                    OptionKind::Deny
                }
                _ => OptionKind::Other,
            };
            options.push(InteractionOption {
                id: option_id,
                label: str_field(offered, "name").to_owned(),
                kind,
            });
        }
        let request_id = id.to_string();
        output.deltas.push(Delta::InteractionRequest(InteractionAsk {
            request_id: request_id.clone(),
            item: Some(ItemKey::Provider(tool_id.clone())),
            request: InteractionRequest::Approval(ApprovalRequest {
                title: format!("Allow {}?", if tool.kind.is_empty() { "this" } else { &tool.kind }),
                detail: Some(str_field(call, "title").to_owned()).filter(|title| !title.is_empty()),
                options: options.clone(),
            }),
        }));
        let offered = options.into_iter().map(|option| option.id).collect();
        self.approvals.insert(request_id, Approval { id, tool: tool_id, rejecting, offered });
    }
}

impl LineBridge for Bridge {
    fn on_line(&mut self, line: &str) -> Output {
        let mut output = Output::default();
        match self.peer.classify(line) {
            Incoming::Response { tag, result } => self.response(tag, result, &mut output),
            Incoming::Notification { method, params } => {
                if method == "session/update" {
                    self.update(&params["update"], &mut output.deltas);
                }
            }
            Incoming::Request { id, method, params } => {
                if method == "session/request_permission" {
                    self.permission(id, &params, &mut output);
                } else {
                    output.writes.push(self.peer.refuse(&id, &method));
                }
            }
            Incoming::Unknown(_) => {}
        }
        output
    }

    /// A prompt still waiting for the agent is lost with it, which is an error too.
    fn exited(&mut self, code: Option<i32>, stderr: Option<&str>) -> Vec<Delta> {
        let turn_open = std::mem::take(&mut self.turn_open);
        let error_if_idle = code != Some(0) || !self.waiting.is_empty();
        stdio::exited(self.agent, turn_open, error_if_idle, code, stderr)
    }
}

/// The values of a select option, whose choices may come in groups.
fn select_values(options: &Value) -> Vec<&str> {
    let mut values = Vec::new();
    for option in options.as_array().into_iter().flatten() {
        match option.get("options") {
            Some(group) => values.extend(select_values(group)),
            None => values.extend(option.get("value").and_then(Value::as_str)),
        }
    }
    values
}

/// A task list written by a tool rather than sent as a `plan` (opencode's `todowrite`): its
/// input's `todos`, entries like the plan's.
fn todos(input: &Value) -> Option<Vec<Todo>> {
    let todos = input.get("todos")?.as_array()?;
    todos
        .iter()
        .all(|todo| todo.get("content").is_some_and(Value::is_string))
        .then(|| plan_entries(&input["todos"]))
}

/// ACP's usage of a prompt. ACP counts the cache apart from the input, as qcc does; writes to it
/// count as cached input, as they do for Claude. Thought tokens are output: when the total says
/// they are not in `outputTokens` (opencode counts them apart), they are added to it.
fn prompt_usage(usage: &Value) -> TokenUsage {
    let tokens = |name: &str| usage.get(name).and_then(Value::as_u64);
    let cached = match (tokens("cachedReadTokens"), tokens("cachedWriteTokens")) {
        (None, None) => None,
        (read, write) => Some(read.unwrap_or(0) + write.unwrap_or(0)),
    };
    let input = tokens("inputTokens").unwrap_or(0);
    let output = tokens("outputTokens").unwrap_or(0);
    let counted = input + output + cached.unwrap_or(0);
    let thought = tokens("thoughtTokens").unwrap_or(0);
    let output = match tokens("totalTokens") {
        Some(total) if total >= counted + thought && thought > 0 => output + thought,
        _ => output,
    };
    TokenUsage { input_tokens: input, output_tokens: output, cached_input_tokens: cached }
}

/// The plan entries' priority is left out.
fn plan_entries(entries: &Value) -> Vec<Todo> {
    entries
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| Todo {
            text: str_field(entry, "content").to_owned(),
            status: match str_field(entry, "status") {
                "completed" => TodoStatus::Completed,
                "in_progress" => TodoStatus::InProgress,
                _ => TodoStatus::Pending,
            },
            active_form: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_keeps_the_lines_it_asked_for() {
        let mut tool = Tool::default();
        tool.merge(&json!({"kind": "read", "title": "a.rs", "status": "pending",
            "rawInput": {"filePath": "/work/a.rs", "offset": 10, "limit": 5}}));
        let ItemShape::FileRead(read) = tool.shape() else { panic!("expected a read") };
        assert_eq!(
            (read.path.as_str(), read.start_line, read.line_count),
            ("/work/a.rs", Some(10), Some(5))
        );
    }

    #[test]
    fn a_task_for_a_sub_agent_is_a_sub_agent_s_call() {
        let mut tool = Tool::default();
        tool.merge(&json!({"kind": "think", "title": "Explore the repo", "status": "pending",
            "rawInput": {"description": "Explore the repo", "prompt": "Find X",
                         "subagent_type": "explore"}}));
        let ItemShape::Tool(ToolItem { subagent: Some(subagent), .. }) = tool.shape() else {
            panic!("expected a sub-agent's call");
        };
        assert_eq!(subagent.kind.as_deref(), Some("explore"));
        assert_eq!(subagent.prompt.as_deref(), Some("Find X"));
        assert_eq!(subagent.description, "Explore the repo");
    }

    fn config() -> Config {
        Config { agent: "agent", cwd: "/work".into(), ..Config::default() }
    }

    const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"resume":{}}}}}"#;
    const INIT_LOAD_ONLY: &str =
        r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"loadSession":true}}}"#;
    const INIT_BARE: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{}}}"#;

    fn method(line: &str) -> String {
        let value: Value = serde_json::from_str(line).unwrap();
        value["method"].as_str().unwrap_or("response").to_owned()
    }

    fn methods(output: &Output) -> Vec<String> {
        output.writes.iter().map(|line| method(line)).collect()
    }

    fn chunk(kind: &str, text: &str) -> String {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {
            "sessionUpdate": kind, "content": {"type": "text", "text": text}}}})
        .to_string()
    }

    /// A bridge with a ready session `s` and a running turn (prompt request id 3).
    fn running() -> Bridge {
        let (mut bridge, _) = Bridge::new(config());
        bridge.on_line(INIT);
        bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
        assert_eq!(bridge.prompt("go").deltas, [Delta::TurnOpen]);
        bridge
    }

    #[test]
    fn an_agent_that_forks_ends_each_turn_at_its_session_and_forks_it_whole() {
        const INIT_FORK: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"sessionCapabilities":{"resume":{},"fork":{}}}}}"#;
        let point = |deltas: &[Delta]| {
            deltas.iter().find_map(|delta| match delta {
                Delta::TurnBoundary(boundary) => Some(boundary.point.clone()),
                _ => None,
            })
        };
        // Without `fork`, a turn has no point.
        let mut bridge = running();
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#);
        assert_eq!(point(&done.deltas), Some(None));

        let fork = || Config { resume: Some("old".into()), fork: true, ..config() };
        let (mut bridge, _) = Bridge::new(fork());
        let asked = bridge.on_line(INIT_FORK);
        assert_eq!(methods(&asked), ["session/fork"]);
        assert!(asked.writes[0].contains(r#""sessionId":"old""#), "{:?}", asked.writes);
        let forked = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"new"}}"#);
        assert_eq!(forked.deltas, [Delta::SessionIdentity("new".into())]);
        bridge.prompt("go");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#);
        assert_eq!(point(&done.deltas), Some(Some("new".into())));

        // An agent that cannot, or a fork it refuses, ends the session.
        let (mut bridge, _) = Bridge::new(fork());
        assert!(bridge.on_line(INIT).fatal);
        let (mut bridge, _) = Bridge::new(fork());
        bridge.on_line(INIT_FORK);
        let refused =
            bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32603,"message":"no"}}"#);
        assert!(refused.fatal && refused.writes.is_empty(), "{refused:?}");
    }

    #[test]
    fn a_prompt_waits_for_the_handshake() {
        let (mut bridge, handshake) = Bridge::new(Config { model: Some("m1".into()), ..config() });
        assert_eq!(methods(&handshake), ["initialize"]);
        // Nothing is sent and no turn opens before the agent has a session.
        assert_eq!(bridge.prompt("hello"), Output::default());
        assert_eq!(methods(&bridge.on_line(INIT)), ["session/new"]);

        // The prompt waits for the model too: it must not run on the agent's default.
        let ready = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1"}}"#);
        assert_eq!(methods(&ready), ["session/set_config_option"]);
        assert_eq!(ready.deltas, [Delta::SessionIdentity("s1".into())]);
        assert!(ready.writes[0].contains("\"value\":\"m1\""));

        // A model the agent does not know is a warning, not a failure.
        let refused = bridge.on_line(
            r#"{"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"model not found"}}"#,
        );
        assert_eq!(methods(&refused), ["session/prompt"]);
        assert_eq!(
            refused.deltas,
            [
                Delta::ProviderWarning("could not select the model: model not found".into()),
                Delta::TurnOpen
            ]
        );
        assert!(refused.writes[0].contains("\"sessionId\":\"s1\""));
    }

    fn params(line: &str) -> Value {
        serde_json::from_str::<Value>(line).unwrap()["params"].clone()
    }

    /// `configOptions` as opencode lists them once the model has effort levels.
    fn options_with_effort(current: &str) -> Value {
        json!([
            {"id": "model", "category": "model", "type": "select", "currentValue": "openai/gpt-5.4",
             "options": [{"value": "openai/gpt-5.4", "name": "GPT-5.4"}]},
            {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select",
             "currentValue": current,
             "options": [{"value": "none"}, {"value": "low"}, {"value": "high"}, {"value": "default"}]},
        ])
    }

    #[test]
    fn the_effort_is_set_after_the_model_and_before_the_prompt() {
        let (mut bridge, _) = Bridge::new(Config {
            model: Some("openai/gpt-5.4".into()),
            effort: Some("high".into()),
            ..config()
        });
        bridge.prompt("hello");
        bridge.on_line(INIT);
        // Before the model is set there is no effort option yet.
        let new = json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s", "configOptions": [
            {"id": "model", "category": "model", "type": "select", "currentValue": "opencode/big-pickle",
             "options": []}]}});
        let ready = bridge.on_line(&new.to_string());
        assert_eq!(methods(&ready), ["session/set_config_option"]);
        assert_eq!(params(&ready.writes[0])["configId"], "model");

        // The notification may come before the answer; the answer names the effort option.
        let notice = json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s",
            "update": {"sessionUpdate": "config_option_update", "configOptions": options_with_effort("none")}}});
        assert_eq!(bridge.on_line(&notice.to_string()), Output::default());
        let model_set = json!({"jsonrpc": "2.0", "id": 3,
            "result": {"configOptions": options_with_effort("none")}});
        let model_set = bridge.on_line(&model_set.to_string());
        assert_eq!(methods(&model_set), ["session/set_config_option"]);
        assert_eq!(
            params(&model_set.writes[0]),
            json!({"sessionId": "s", "configId": "effort", "value": "high"})
        );
        assert!(model_set.deltas.is_empty(), "{:?}", model_set.deltas);

        let effort_set = json!({"jsonrpc": "2.0", "id": 4,
            "result": {"configOptions": options_with_effort("high")}});
        let effort_set = bridge.on_line(&effort_set.to_string());
        assert_eq!(methods(&effort_set), ["session/prompt"]);
        assert_eq!(effort_set.deltas, [Delta::TurnOpen]);
    }

    #[test]
    fn an_effort_the_agent_does_not_offer_is_a_warning() {
        let start = |effort: &str| {
            let (mut bridge, _) = Bridge::new(Config { effort: Some(effort.into()), ..config() });
            bridge.prompt("hello");
            bridge.on_line(INIT);
            bridge
        };
        // No `thought_level` option at all: the prompt goes on the agent's own effort.
        let mut bridge = start("high");
        let ready = bridge
            .on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s","configOptions":[]}}"#);
        assert_eq!(methods(&ready), ["session/prompt"]);
        assert!(
            matches!(
                &ready.deltas[..],
                [Delta::SessionIdentity(_), Delta::ProviderWarning(w), Delta::TurnOpen]
                    if w.contains("no effort levels") && w.contains("high")
            ),
            "{:?}",
            ready.deltas
        );

        // An option without that level.
        let mut bridge = start("max");
        let new = json!({"jsonrpc": "2.0", "id": 2,
            "result": {"sessionId": "s", "configOptions": options_with_effort("none")}});
        let ready = bridge.on_line(&new.to_string());
        assert_eq!(methods(&ready), ["session/prompt"]);
        assert!(
            matches!(
                &ready.deltas[..],
                [Delta::SessionIdentity(_), Delta::ProviderWarning(w), Delta::TurnOpen] if w.contains("max")
            ),
            "{:?}",
            ready.deltas
        );

        // The agent refusing the level is a warning too, and the prompt still goes.
        let mut bridge = start("low");
        let new = json!({"jsonrpc": "2.0", "id": 2,
            "result": {"sessionId": "s", "configOptions": options_with_effort("none")}});
        assert_eq!(methods(&bridge.on_line(&new.to_string())), ["session/set_config_option"]);
        let refused =
            bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"no"}}"#);
        assert_eq!(methods(&refused), ["session/prompt"]);
        assert_eq!(
            refused.deltas,
            [Delta::ProviderWarning("could not set the effort: no".into()), Delta::TurnOpen]
        );
    }

    #[test]
    fn a_resumed_or_forked_session_gets_its_effort_too() {
        const INIT_FORK: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"sessionCapabilities":{"resume":{},"fork":{}}}}}"#;
        for fork in [false, true] {
            let (mut bridge, _) = Bridge::new(Config {
                resume: Some("old".into()),
                fork,
                effort: Some("low".into()),
                ..config()
            });
            bridge.on_line(INIT_FORK);
            let continued = json!({"jsonrpc": "2.0", "id": 2,
                "result": {"sessionId": "new", "configOptions": options_with_effort("high")}});
            let continued = bridge.on_line(&continued.to_string());
            assert_eq!(methods(&continued), ["session/set_config_option"], "fork: {fork}");
            let session = if fork { "new" } else { "old" };
            assert_eq!(
                params(&continued.writes[0]),
                json!({"sessionId": session, "configId": "effort", "value": "low"})
            );
            assert_eq!(bridge.prompt("hi"), Output::default(), "held until the effort is set");
            let set = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{}}"#);
            assert_eq!(methods(&set), ["session/prompt"]);
        }
    }

    #[test]
    fn grouped_choices_count_as_choices() {
        let grouped = json!([{"group": "g", "name": "G", "options": [{"value": "a"}, {"value": "b"}]},
                             {"value": "c"}]);
        assert_eq!(select_values(&grouped), ["a", "b", "c"]);
    }

    #[test]
    fn continuing_prefers_resume_then_load_then_a_new_session() {
        let resume = || Bridge::new(Config { resume: Some("old".into()), ..config() }).0;

        let mut bridge = resume();
        let request = bridge.on_line(INIT);
        assert_eq!(methods(&request), ["session/resume"]);
        assert!(request.writes[0].contains("\"sessionId\":\"old\""));
        // A resumed session is already known to the core: nothing to announce.
        assert_eq!(bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{}}"#), Output::default());
        assert_eq!(methods(&bridge.prompt("hi")), ["session/prompt"]);

        let mut bridge = resume();
        assert_eq!(methods(&bridge.on_line(INIT_LOAD_ONLY)), ["session/load"]);
        // `load` replays the conversation; none of it is new.
        assert_eq!(bridge.on_line(&chunk("agent_message_chunk", "old answer")), Output::default());
        bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{}}"#);
        bridge.prompt("hi");
        assert_eq!(bridge.on_line(&chunk("agent_message_chunk", "new")).deltas.len(), 1);

        let mut bridge = resume();
        let fallback = bridge.on_line(INIT_BARE);
        assert_eq!(methods(&fallback), ["session/new"]);
        assert!(matches!(fallback.deltas[..], [Delta::ProviderWarning(_)]));

        // The agent no longer has the session: say so and start over.
        let mut bridge = resume();
        bridge.on_line(INIT);
        let gone = bridge
            .on_line(r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32002,"message":"not found"}}"#);
        assert_eq!(methods(&gone), ["session/new"]);
        assert!(matches!(&gone.deltas[..], [Delta::ProviderWarning(w)] if w.contains("not found")));
        let fresh = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"sessionId":"new"}}"#);
        assert_eq!(fresh.deltas, [Delta::SessionIdentity("new".into())]);
    }

    #[test]
    fn mcp_servers_go_with_every_session_request() {
        let servers = vec![
            McpServer {
                name: "docs".into(),
                transport: McpTransport::Stdio(McpStdio {
                    command: "npx".into(),
                    args: vec!["docs-mcp".into()],
                    env: vec![("TOKEN".into(), "t".into())],
                }),
            },
            McpServer {
                name: "web".into(),
                transport: McpTransport::Http(McpHttp {
                    url: "https://example.com/mcp".into(),
                    headers: vec![("Authorization".into(), "Bearer x".into())],
                }),
            },
        ];
        let docs = json!({"name": "docs", "command": "npx", "args": ["docs-mcp"],
                          "env": [{"name": "TOKEN", "value": "t"}]});
        let request = |line: &str| -> Value { serde_json::from_str(line).unwrap() };

        // An agent without HTTP support gets the stdio server and a warning.
        let (mut bridge, _) = Bridge::new(Config { mcp_servers: servers.clone(), ..config() });
        let new = bridge.on_line(INIT);
        assert_eq!(request(&new.writes[0])["params"]["mcpServers"], json!([docs]));
        assert!(matches!(&new.deltas[..], [Delta::ProviderWarning(w)] if w.contains("web")));

        // One that takes HTTP gets both, on a resumed session too.
        let init = r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"sessionCapabilities":{"resume":{}},"mcpCapabilities":{"http":true}}}}"#;
        let (mut bridge, _) =
            Bridge::new(Config { resume: Some("s".into()), mcp_servers: servers, ..config() });
        let resume = bridge.on_line(init);
        assert_eq!(method(&resume.writes[0]), "session/resume");
        assert_eq!(
            request(&resume.writes[0])["params"]["mcpServers"],
            json!([docs, {"type": "http", "name": "web", "url": "https://example.com/mcp",
                          "headers": [{"name": "Authorization", "value": "Bearer x"}]}])
        );
        assert!(resume.deltas.is_empty());
    }

    #[test]
    fn a_refused_handshake_ends_the_session() {
        let (mut bridge, _) = Bridge::new(config());
        bridge.prompt("hello");
        let refused = bridge.on_line(r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Authentication required"}}"#);
        assert!(refused.fatal);
        assert!(matches!(
            &refused.deltas[..],
            [Delta::ProviderError(e), Delta::SessionEnded(Some(_))] if e.contains("Authentication required")
        ));
    }

    #[test]
    fn thought_and_message_are_separate_items() {
        let mut bridge = running();
        let thought = bridge.on_line(&chunk("agent_thought_chunk", "hm"));
        assert!(
            matches!(&thought.deltas[..], [Delta::ItemTextDelta(d)] if d.channel == TextChannel::Reasoning)
        );
        let answer = bridge.on_line(&chunk("agent_message_chunk", "yes"));
        assert!(matches!(
            &answer.deltas[..],
            [Delta::ItemTextClose(c), Delta::ItemTextDelta(d)]
                if c.channel == TextChannel::Reasoning && d.channel == TextChannel::AgentMessage
        ));
        assert_eq!(bridge.on_line(&chunk("agent_message_chunk", "")), Output::default());
    }

    #[test]
    fn a_plan_is_a_task_list_snapshot_that_ends_the_text_above_it() {
        let mut bridge = running();
        bridge.on_line(&chunk("agent_message_chunk", "let me plan"));
        let plan = json!({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {
            "sessionUpdate": "plan", "entries": [
                {"content": "Read the code", "priority": "high", "status": "completed"},
                {"content": "Fix it", "priority": "medium", "status": "in_progress"},
                {"content": "Ship it", "priority": "low", "status": "pending"}]}}});
        let updated = bridge.on_line(&plan.to_string());
        assert_eq!(
            updated.deltas,
            [Delta::ItemClose(ItemClose {
                parent: None,
                key: ItemKey::Anonymous("plan".into()),
                shape: ItemShape::Todos(vec![
                    Todo {
                        text: "Read the code".into(),
                        status: TodoStatus::Completed,
                        active_form: None
                    },
                    Todo {
                        text: "Fix it".into(),
                        status: TodoStatus::InProgress,
                        active_form: None
                    },
                    Todo { text: "Ship it".into(), status: TodoStatus::Pending, active_form: None },
                ]),
                status: ItemStatus::Completed,
            })]
        );
        // The message goes on as a new stream, not as the end of the old one.
        let more = bridge.on_line(&chunk("agent_message_chunk", "done"));
        assert!(matches!(&more.deltas[..], [Delta::ItemTextDelta(_)]), "{:?}", more.deltas);
    }

    #[test]
    fn reads_and_writes_of_the_cache_are_cached_input() {
        let mut bridge = running();
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":5,"outputTokens":1,"cachedReadTokens":2,"cachedWriteTokens":3}}}"#);
        let Some(Delta::Usage(usage)) = done.deltas.first() else { panic!("{:?}", done.deltas) };
        let expected =
            TokenUsage { input_tokens: 5, output_tokens: 1, cached_input_tokens: Some(5) };
        assert_eq!((usage.total, usage.last), (expected, expected));
    }

    #[test]
    fn queued_prompts_run_one_at_a_time() {
        let mut bridge = running();
        assert_eq!(bridge.prompt("second"), Output::default(), "held while a prompt is in flight");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":5,"outputTokens":1,"cachedReadTokens":2}}}"#);
        assert_eq!(methods(&done), ["session/prompt"]);
        assert!(matches!(
            &done.deltas[..],
            [Delta::Usage(_), Delta::TurnBoundary(b), Delta::TurnOpen]
                if b.status == TurnStatus::Completed
        ));
        let failed =
            bridge.on_line(r#"{"jsonrpc":"2.0","id":4,"result":{"stopReason":"max_tokens"}}"#);
        assert!(matches!(
            &failed.deltas[..],
            [Delta::TurnBoundary(b)] if b.status == TurnStatus::Failed
                && b.error.as_deref() == Some("the agent stopped: max_tokens")
        ));
    }

    #[test]
    fn cancel_settles_now_and_holds_the_next_prompt_until_the_agent_caught_up() {
        let mut bridge = running();
        let permission = bridge.on_line(r#"{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"t","kind":"execute","title":"rm -rf x"},"options":[{"optionId":"once","kind":"allow_once","name":"Allow"}]}}"#);
        assert!(matches!(
            &permission.deltas[..],
            [Delta::ItemOpen(_), Delta::InteractionRequest(_)]
        ));

        let cancel = bridge.interrupt();
        assert_eq!(methods(&cancel), ["session/cancel", "response"]);
        assert!(cancel.writes[1].contains("\"outcome\":\"cancelled\""));
        assert!(
            matches!(&cancel.deltas[..], [Delta::TurnBoundary(b)] if b.status == TurnStatus::Interrupted)
        );
        assert_eq!(bridge.interrupt(), Output::default());

        assert_eq!(bridge.prompt("next"), Output::default());
        assert_eq!(bridge.on_line(&chunk("agent_message_chunk", "late")), Output::default());
        let caught_up =
            bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}"#);
        assert_eq!(methods(&caught_up), ["session/prompt"]);
        assert_eq!(caught_up.deltas, [Delta::TurnOpen]);
    }

    #[test]
    fn the_permission_mode_answers_for_the_user() {
        let ask = |kind: &str| {
            json!({"jsonrpc": "2.0", "id": 5, "method": "session/request_permission", "params": {
            "toolCall": {"toolCallId": "t", "kind": kind, "title": "x"},
            "options": [
                {"optionId": "always", "kind": "allow_always", "name": "Always"},
                {"optionId": "once", "kind": "allow_once", "name": "Once"},
                {"optionId": "no", "kind": "reject_once", "name": "No"},
            ]}})
            .to_string()
        };
        let with_mode = |mode| {
            let (mut bridge, _) = Bridge::new(Config { mode, ..config() });
            bridge.on_line(INIT);
            bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
            bridge.prompt("go");
            bridge
        };
        let answered = |output: &Output| {
            // Allowed once, never "always": a mode is not a standing rule in the agent.
            output.writes.len() == 1
                && output.writes[0].contains("\"optionId\":\"once\"")
                && !output.deltas.iter().any(|d| matches!(d, Delta::InteractionRequest(_)))
        };
        let asked = |output: &Output| {
            output.writes.is_empty()
                && output.deltas.iter().any(|d| matches!(d, Delta::InteractionRequest(_)))
        };

        assert!(answered(&with_mode(Some(PermissionMode::Full)).on_line(&ask("execute"))));
        assert!(answered(&with_mode(Some(PermissionMode::Full)).on_line(&ask("edit"))));
        for kind in ["edit", "execute"] {
            assert!(asked(&with_mode(Some(PermissionMode::Ask)).on_line(&ask(kind))));
            assert!(asked(&with_mode(None).on_line(&ask(kind))));
        }

        // The user's refusal goes back to the agent, and the call settles as declined.
        let mut bridge = with_mode(Some(PermissionMode::Ask));
        let request = bridge.on_line(&ask("edit"));
        let Some(Delta::InteractionRequest(interaction)) = request.deltas.last() else {
            panic!("{request:?}")
        };
        let refused = bridge
            .resolve(&interaction.request_id, &InteractionResolution::Selected("no".into()))
            .unwrap();
        assert!(refused.writes[0].contains("\"optionId\":\"no\""), "{refused:?}");
        let failed = bridge.on_line(&update(json!({"sessionUpdate": "tool_call_update",
            "toolCallId": "t", "status": "failed"})));
        assert!(
            matches!(
                &failed.deltas[..],
                [Delta::ItemClose(ItemClose { status: ItemStatus::Declined, .. })]
            ),
            "{failed:?}"
        );
    }

    #[test]
    fn a_todo_list_written_by_a_tool_is_a_task_list() {
        // opencode 1.19.4's `todowrite`, as recorded.
        let mut bridge = running();
        let pending = bridge.on_line(&update(json!({"sessionUpdate": "tool_call",
            "toolCallId": "c", "title": "todowrite", "kind": "other", "status": "pending",
            "locations": [], "rawInput": {}})));
        assert_eq!(pending.deltas, []);
        let todos = json!([
            {"content": "First task", "status": "in_progress", "priority": "medium"},
            {"content": "Second task", "status": "pending", "priority": "medium"}]);
        let expected = ItemShape::Todos(vec![
            Todo { text: "First task".into(), status: TodoStatus::InProgress, active_form: None },
            Todo { text: "Second task".into(), status: TodoStatus::Pending, active_form: None },
        ]);
        let running_ = bridge.on_line(&update(json!({"sessionUpdate": "tool_call_update",
            "toolCallId": "c", "status": "in_progress", "kind": "other", "title": "todowrite",
            "rawInput": {"todos": todos}})));
        assert!(matches!(&running_.deltas[..], [Delta::ItemOpen(open)] if open.shape == expected));
        let done = bridge.on_line(&update(json!({"sessionUpdate": "tool_call_update",
            "toolCallId": "c", "status": "completed", "title": "2 todos",
            "rawOutput": {"output": "[...]", "metadata": {"todos": todos}}})));
        assert_eq!(
            done.deltas,
            [Delta::ItemClose(ItemClose {
                parent: None,
                key: ItemKey::Provider("c".into()),
                shape: expected,
                status: ItemStatus::Completed,
            })]
        );
        // Other tools with a `todos` field of another shape stay tools.
        let mut tool = Tool::default();
        tool.merge(&json!({"kind": "other", "title": "x", "rawInput": {"todos": 3}}));
        assert!(matches!(tool.shape(), ItemShape::Tool(_)));
    }

    #[test]
    fn thought_tokens_counted_apart_from_the_output_are_output() {
        // opencode: the total has input, output, thoughts and the cache.
        let usage = json!({"inputTokens": 316, "outputTokens": 24, "thoughtTokens": 140,
            "totalTokens": 14816, "cachedReadTokens": 14336});
        assert_eq!(
            prompt_usage(&usage),
            TokenUsage { input_tokens: 316, output_tokens: 164, cached_input_tokens: Some(14336) }
        );
        // An agent whose output already holds its thoughts.
        let usage = json!({"inputTokens": 10, "outputTokens": 5, "thoughtTokens": 3,
            "totalTokens": 15});
        assert_eq!(prompt_usage(&usage).output_tokens, 5);
    }

    #[test]
    fn an_agent_that_reports_only_the_last_request_has_its_session_read() {
        let init = |version: &str| {
            json!({"jsonrpc": "2.0", "id": 1, "result": {"agentCapabilities": {},
                "agentInfo": {"name": "OpenCode", "version": version}}})
            .to_string()
        };
        let session = |version: &str| {
            let (mut bridge, _) =
                Bridge::new(Config { last_request_usage_before: Some(2), ..config() });
            bridge.on_line(&init(version));
            bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
            bridge.prompt("go");
            bridge
        };
        const DONE: &str = r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":400,"outputTokens":8,"totalTokens":13208,"cachedReadTokens":12800}}}"#;
        let step =
            TokenUsage { input_tokens: 400, output_tokens: 8, cached_input_tokens: Some(12800) };
        let usage = |deltas: &[Delta]| {
            deltas.iter().find_map(|delta| match delta {
                Delta::Usage(usage) => Some((usage.total, usage.last)),
                _ => None,
            })
        };

        // 2.x counts the turn: nothing to read.
        let mut new = session("2.0.32");
        assert_eq!(usage(&new.on_line(DONE).deltas), Some((step, step)));
        assert_eq!(new.take_usage_read(), None);

        // 1.x: the total waits for the session's own count.
        let mut old = session("1.19.4");
        assert_eq!(usage(&old.on_line(DONE).deltas), Some((NOTHING, step)));
        assert_eq!(old.take_usage_read().as_deref(), Some("s"));
        assert_eq!(old.take_usage_read(), None, "once per turn");
        let whole = TokenUsage {
            input_tokens: 13825,
            output_tokens: 151,
            cached_input_tokens: Some(25600),
        };
        assert_eq!(usage(&old.session_usage(Some(whole))), Some((whole, step)));
        // A read that failed counts the last request rather than nothing.
        let mut failed = session("1.19.4");
        failed.on_line(DONE);
        assert_eq!(usage(&failed.session_usage(None)), Some((step, step)));
    }

    #[test]
    fn requests_we_do_not_serve_are_refused() {
        let mut bridge = running();
        let refused =
            bridge.on_line(r#"{"jsonrpc":"2.0","id":1,"method":"fs/write_text_file","params":{}}"#);
        assert!(refused.writes[0].contains("-32601"));
        assert!(refused.deltas.is_empty());
        assert!(bridge.resolve("nope", &InteractionResolution::Cancelled).is_err());
    }

    fn attachment(name: &str, mime: &str, data: Option<&[u8]>) -> Attachment {
        Attachment {
            name: name.into(),
            mime: mime.into(),
            path: format!("/data/attachments/{name}"),
            size: 3,
            data: data.map(<[u8]>::to_vec),
        }
    }

    fn prompt_of(output: &Output) -> Value {
        let line = output.writes.iter().find(|line| method(line) == "session/prompt").unwrap();
        serde_json::from_str::<Value>(line).unwrap()["params"]["prompt"].clone()
    }

    #[test]
    fn images_go_as_image_content_only_to_an_agent_that_takes_them() {
        let attachments = vec![
            attachment("shot.png", "image/png", Some(b"abc")),
            attachment("a.txt", "text/plain", None),
        ];
        let prompt =
            || Prompt { text: "look".into(), notes: Vec::new(), attachments: attachments.clone() };

        let (mut bridge, _) = Bridge::new(config());
        bridge.prompt_with(prompt());
        bridge.on_line(
            r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"promptCapabilities":{"image":true}}}}"#,
        );
        let ready = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
        let sent = prompt_of(&ready);
        assert_eq!(sent[0], json!({"type": "image", "mimeType": "image/png", "data": "YWJj"}));
        let text = sent[1]["text"].as_str().unwrap();
        assert!(
            text.contains("a.txt (text/plain, 3 bytes)") && !text.contains("shot.png"),
            "{text}"
        );

        // An agent that does not say it takes images is told where they are.
        let (mut bridge, _) = Bridge::new(config());
        bridge.prompt_with(prompt());
        bridge.on_line(INIT_BARE);
        let ready = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
        let sent = prompt_of(&ready);
        assert_eq!(sent.as_array().unwrap().len(), 1);
        let text = sent[0]["text"].as_str().unwrap();
        assert!(
            text.contains("shot.png (image/png, 3 bytes): /data/attachments/shot.png"),
            "{text}"
        );
        assert!(text.ends_with("look"), "{text}");
    }

    #[test]
    fn a_command_goes_first_before_the_session_context() {
        let (mut bridge, _) =
            Bridge::new(Config { context: Some("qcc context".into()), ..config() });
        bridge.prompt_with(Prompt {
            text: "/review src".into(),
            notes: vec!["a note".into()],
            attachments: Vec::new(),
        });
        bridge.on_line(INIT_BARE);
        let sent =
            prompt_of(&bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#));
        let first = sent[0]["text"].as_str().unwrap();
        assert!(first.starts_with("/review src\n\n<qcc-notes>"), "{first}");
        assert_eq!(sent[1]["text"], "qcc context");
    }

    fn update(update: Value) -> String {
        json!({"jsonrpc": "2.0", "method": "session/update",
            "params": {"sessionId": "s", "update": update}})
        .to_string()
    }

    fn context_usage(used: u64) -> String {
        update(json!({"sessionUpdate": "usage_update", "used": used, "size": 200_000,
            "cost": {"amount": 0, "currency": "USD"}}))
    }

    #[test]
    fn compacting_is_a_prompt_of_the_agent_s_command_that_reports_the_compaction() {
        let (mut bridge, _) = Bridge::new(Config {
            resume: Some("s".into()),
            compact_command: Some("/compact"),
            context: Some("qcc context".into()),
            ..config()
        });
        assert_eq!(bridge.compact(), Output::default(), "held until the session is up");
        bridge.on_line(INIT);
        let resumed = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{}}"#);
        assert_eq!(prompt_of(&resumed), json!([{"type": "text", "text": "/compact"}]));
        assert_eq!(resumed.deltas, [Delta::TurnOpen]);

        bridge.on_line(&context_usage(14_547));
        bridge.on_line(&chunk("agent_message_chunk", "summary"));
        bridge.on_line(&context_usage(563));
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#);
        assert!(
            matches!(
                &done.deltas[..],
                [
                    Delta::ItemTextClose(_),
                    Delta::Usage(usage),
                    Delta::ContextCompacted(c),
                    Delta::TurnBoundary(b)
                ] if *c == Compaction { automatic: false, tokens_before: None, tokens_after: Some(563) }
                    && usage.context_used == Some(563)
                    && usage.total == NOTHING
                    && b.status == TurnStatus::Completed
            ),
            "{:?}",
            done.deltas
        );

        // The context was known this time; the user typed the command, with instructions.
        bridge.prompt("/compact keep the plan");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}"#);
        assert!(!done.deltas.iter().any(|d| matches!(d, Delta::Usage(_))), "nothing changed");
        assert_eq!(
            done.deltas[0],
            Delta::ContextCompacted(Compaction {
                automatic: false,
                tokens_before: Some(563),
                tokens_after: None
            })
        );

        // A plain prompt, a failed or an interrupted compaction compacted nothing.
        bridge.prompt("hi");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}"#);
        assert!(!done.deltas.iter().any(|d| matches!(d, Delta::ContextCompacted(_))));
        bridge.compact();
        let failed = bridge
            .on_line(r#"{"jsonrpc":"2.0","id":6,"error":{"code":-32603,"message":"no model"}}"#);
        assert!(
            matches!(&failed.deltas[..], [Delta::TurnBoundary(b)] if b.status == TurnStatus::Failed)
        );
        bridge.compact();
        let interrupted = bridge.interrupt();
        assert!(!interrupted.deltas.iter().any(|d| matches!(d, Delta::ContextCompacted(_))));
    }

    #[test]
    fn without_a_compact_command_compact_lookalikes_are_plain_prompts() {
        let mut bridge = running();
        bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#);
        bridge.prompt("/compact");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}"#);
        assert!(matches!(&done.deltas[..], [Delta::TurnBoundary(_)]), "{:?}", done.deltas);
    }

    #[test]
    fn a_command_s_exit_code_and_output_come_from_its_raw_output() {
        let command = |raw_output: Value, content: Value| {
            let mut tool = Tool::default();
            tool.merge(&json!({"kind": "execute", "title": "false", "status": "pending",
                "rawInput": {"command": "false"}}));
            tool.merge(&json!({"status": "failed", "rawOutput": raw_output, "content": content}));
            let ItemShape::Command(command) = tool.shape() else { panic!("expected a command") };
            (command.output, command.exit_code)
        };
        // opencode's bash: the code in `metadata.exit`, and no content.
        assert_eq!(
            command(
                json!({"output": "hi\n", "metadata": {"output": "hi\n", "exit": 0, "truncated": false}}),
                Value::Null
            ),
            (Some("hi\n".into()), Some(0))
        );
        // Other names; content, when there is any, is the output.
        let content = json!([{"type": "content", "content": {"type": "text", "text": "boom"}}]);
        assert_eq!(
            command(json!({"output": "raw", "exitCode": 2}), content),
            (Some("boom".into()), Some(2))
        );
        assert_eq!(command(json!({"exit_code": 127}), json!([])), (None, Some(127)));
        assert_eq!(command(Value::Null, json!([])), (None, None));
    }

    fn table(models: &[(&str, ModelTraits)]) -> ModelTable {
        let table = ModelTable::default();
        table.borrow_mut().extend(models.iter().map(|(id, traits)| ((*id).to_owned(), *traits)));
        table
    }

    const INIT_IMAGES: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"promptCapabilities":{"image":true}}}}"#;

    #[test]
    fn a_model_that_cannot_look_at_images_is_told_where_they_are() {
        let models = table(&[
            ("opencode/big-pickle", ModelTraits { context_window: None, images: Some(false) }),
            ("openai/gpt-5.4", ModelTraits { context_window: None, images: Some(true) }),
        ]);
        let send = |model: &str| {
            let (mut bridge, _) = Bridge::new(Config { models: models.clone(), ..config() });
            bridge.prompt_with(Prompt {
                text: "look".into(),
                notes: Vec::new(),
                attachments: vec![attachment("shot.png", "image/png", Some(b"abc"))],
            });
            bridge.on_line(INIT_IMAGES);
            // The agent's default model, as its options name it.
            let new = json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s", "configOptions": [
                {"id": "model", "category": "model", "type": "select", "currentValue": model, "options": []}]}});
            prompt_of(&bridge.on_line(&new.to_string()))
        };
        let blind = send("opencode/big-pickle");
        assert_eq!(blind.as_array().unwrap().len(), 1, "{blind}");
        assert!(blind[0]["text"].as_str().unwrap().contains("/data/attachments/shot.png"));
        assert_eq!(send("openai/gpt-5.4")[0]["type"], "image");
        // A model the listing did not name goes by what the agent says.
        assert_eq!(send("other/model")[0]["type"], "image");
    }

    #[test]
    fn a_fresh_session_tells_its_model_s_context_window_before_any_turn() {
        let models = table(&[(
            "openai/gpt-5.4",
            ModelTraits { context_window: Some(400_000), images: None },
        )]);
        let window = |deltas: &[Delta]| {
            deltas.iter().find_map(|delta| match delta {
                Delta::Usage(usage) => Some((usage.model_context_window, usage.context_used)),
                _ => None,
            })
        };
        // The chosen model: known once the agent switched to it.
        let (mut bridge, _) = Bridge::new(Config {
            model: Some("openai/gpt-5.4".into()),
            models: models.clone(),
            ..config()
        });
        bridge.on_line(INIT);
        let new = bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s"}}"#);
        assert_eq!(window(&new.deltas), None);
        let set = bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{}}"#);
        assert_eq!(window(&set.deltas), Some((Some(400_000), None)));
        // It goes with the turn's usage too, until the agent says otherwise.
        bridge.prompt("hi");
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn","usage":{"inputTokens":5,"outputTokens":1}}}"#);
        assert_eq!(window(&done.deltas), Some((Some(400_000), None)));
        bridge.prompt("again");
        bridge.on_line(&context_usage(900));
        let done = bridge.on_line(r#"{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn","usage":{"inputTokens":5,"outputTokens":1}}}"#);
        assert_eq!(window(&done.deltas), Some((Some(200_000), Some(900))));

        // A continued session has its context in the thread already: nothing to report.
        let (mut bridge, _) = Bridge::new(Config {
            model: Some("openai/gpt-5.4".into()),
            resume: Some("old".into()),
            models,
            ..config()
        });
        bridge.on_line(INIT);
        bridge.on_line(r#"{"jsonrpc":"2.0","id":2,"result":{}}"#);
        assert_eq!(window(&bridge.on_line(r#"{"jsonrpc":"2.0","id":3,"result":{}}"#).deltas), None);
    }
}
