//! Claude Code provider.
//!
//! One `claude -p` process per thread, speaking stream-json in both directions. The
//! dialect lives in [`bridge`], which is pure; this file only moves bytes between the
//! process and the bridge.

pub mod bridge;
pub mod commands;
pub mod limits;
pub mod models;
mod probe;
pub mod skills;
pub mod tasks;
pub mod waits;

use qcc_plugin_sdk::prelude::*;
use qcc_plugin_sdk::stdio::{Probes, Sessions};

use bridge::Bridge;
use tasks::Tasks;

const PROGRAM: &str = "claude";

/// How a read-only session is started. `dontAsk` refuses whatever is not allowed
/// here without asking; only the tools that read are there at all, and Bash only
/// for the commands that look. `--restricted` keeps the user's settings files out,
/// so allow rules of their own cannot loosen it.
fn read_only_args() -> Vec<String> {
    let mut args: Vec<String> =
        ["--permission-mode", "dontAsk", "--restricted", "--tools", "Read,Grep,Glob,Bash"]
            .map(String::from)
            .into();
    args.push("--allowedTools".into());
    args.extend(
        qcc_plugin_sdk::READ_ONLY_COMMANDS.iter().map(|command| format!("Bash({command}:*)")),
    );
    args
}

#[derive(Default)]
struct ClaudeCode {
    sessions: Sessions<Bridge>,
    probes: Probes,
    /// The user asked for Claude Code's task tools (the `todo-tools` setting).
    todo_tools: bool,
}

impl Provider for ClaudeCode {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: "claude-code".into(),
            name: "Claude Code".into(),
            // The Claude mark; where it comes from is noted inside the file.
            icon: Some(include_str!("../icon.svg").into()),
            capabilities: ProviderCapabilities {
                resume: true,
                steer: true,
                permission_modes: vec![
                    PermissionMode::ReadOnly,
                    PermissionMode::Ask,
                    PermissionMode::AcceptEdits,
                    PermissionMode::Auto,
                    PermissionMode::Full,
                ],
                mcp_live: true,
                compact: true,
                list_skills: true,
                list_commands: true,
                context_usage: true,
                images: true,
                rate_limits: true,
                fork: ForkSupport::Any,
            },
        }
    }

    fn start(&mut self, start: SessionStart) -> Result<SessionStarted, String> {
        let mut args: Vec<String> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            // Permission prompts come to us as control requests instead of being denied.
            "--permission-prompt-tool",
            "stdio",
        ]
        .map(String::from)
        .into();
        if let Some(model) = &start.model {
            args.extend(["--model".to_owned(), model.clone()]);
        }
        if let Some(effort) = &start.effort {
            args.extend(["--effort".to_owned(), effort.clone()]);
        }
        if start.permission_mode == Some(PermissionMode::ReadOnly) {
            args.extend(read_only_args());
        } else if let Some(mode) = start.permission_mode {
            // Without the flag the user's own Claude Code settings decide.
            let mode = match mode {
                PermissionMode::ReadOnly => unreachable!("handled above"),
                PermissionMode::Ask => "manual",
                PermissionMode::AcceptEdits => "acceptEdits",
                PermissionMode::Auto => "auto",
                PermissionMode::Full => "bypassPermissions",
            };
            args.extend(["--permission-mode".to_owned(), mode.to_owned()]);
        }
        if let Some(session) = &start.resume {
            args.extend(["--resume".to_owned(), session.clone()]);
        }
        // A fork keeps the transcript up to and including the turn's last message, in
        // a session of its own; the one it comes from is not touched.
        if let Some(point) = &start.fork_at {
            args.extend([
                "--resume-session-at".to_owned(),
                point.clone(),
                "--fork-session".to_owned(),
            ]);
        }
        // The project's other folders are working directories too.
        for dir in &start.extra_dirs {
            args.extend(["--add-dir".to_owned(), dir.clone()]);
        }
        // Added to the servers of the user's Claude Code configuration. The flag takes
        // several values, so the config goes in the same argument.
        if let Some(config) = bridge::mcp_config(&start.mcp_servers) {
            args.push(format!("--mcp-config={config}"));
        }
        if let Some(skills) = skills_prompt(&start.skills) {
            args.extend(["--append-system-prompt".to_owned(), skills]);
        }
        let mut env = start.env;
        // Claude Code gives its task tools only to older models; for the Claude 5
        // family they are off on purpose, so they are turned on only when the user
        // asks (see `tasks`). A variable the user set in the environment stands.
        if self.todo_tools && !env.iter().any(|(name, _)| name == TODO_TOOLS) {
            env.push((TODO_TOOLS.to_owned(), "1".to_owned()));
        }
        let process = process::spawn(&process::SpawnOptions {
            program: PROGRAM.into(),
            args,
            env,
            cwd: Some(start.cwd),
        })?;

        // A fork's session is new, and named by the agent once it answers.
        let resumed = start.resume.clone().filter(|_| start.fork_at.is_none());
        let mut bridge = Bridge::new(resumed.clone());
        // The conversation goes on, and so does its task list: Claude Code still has
        // it, the new bridge has to be told. A fork starts from its source's list.
        if let Some(source) = &start.resume {
            bridge = bridge.with_tasks(load_tasks(source));
        }
        if start.permission_mode == Some(PermissionMode::ReadOnly) {
            bridge = bridge.read_only();
        }
        self.sessions.insert(&start.thread, process, bridge);
        deltas::emit(&start.thread, &[Delta::SessionReset])?;
        if let Some(prompt) = &start.prompt {
            self.sessions.run(&start.thread, |bridge| {
                let prompt = bridge.compose(prompt, &start.prompt_notes, &start.prompt_attachments);
                bridge.prompt_message(&prompt)
            })?;
        }
        // After the prompt, which must not wait on it; the agent answers either way.
        // Only a status: an agent already gone is reported by its exit, not here.
        if let Ok(bridge) = self.sessions.bridge(&start.thread) {
            let mut query = bridge.query_mcp();
            // What the context holds before a word is said: prompts, tools, memory.
            query.writes.extend(bridge.query_context().writes);
            // The account's limits, before the first turn reports them.
            query.writes.extend(bridge.query_limits().writes);
            if let Err(error) = self.sessions.apply(&start.thread, query) {
                log::debug(format!("thread {}: cannot ask for MCP status: {error}", start.thread));
            }
        }
        // A new session is named by the agent's first message; the bridge reports it
        // with `session-identity` when it arrives.
        Ok(SessionStarted { provider_session: resumed })
    }

    fn input(&mut self, input: ThreadInput) -> Result<(), String> {
        self.sessions.run(&input.thread, |bridge| {
            let message = bridge.compose(&input.text, &input.notes, &input.attachments);
            bridge.prompt_message(&message)
        })
    }

    fn compact(&mut self, thread: String) -> Result<(), String> {
        self.sessions.run(&thread, Bridge::compact)
    }

    fn steer(&mut self, input: ThreadInput) -> Result<(), String> {
        self.sessions.run(&input.thread, |bridge| {
            let message = bridge.compose(&input.text, &input.notes, &input.attachments);
            bridge.steer_message(&message)
        })
    }

    fn interrupt(&mut self, thread: String) -> Result<(), String> {
        let Ok(bridge) = self.sessions.bridge(&thread) else {
            return Ok(());
        };
        let output = bridge.interrupt();
        self.sessions.apply(&thread, output)
    }

    fn stop(&mut self, thread: String) -> Result<(), String> {
        let Some(mut bridge) = self.sessions.kill(&thread) else {
            return Ok(());
        };
        deltas::emit(&thread, &bridge.stopped())
    }

    fn set_mcp_servers(&mut self, update: McpServersUpdate) -> Result<(), String> {
        self.sessions.run(&update.thread, |bridge| bridge.set_mcp_servers(&update.servers))
    }

    fn resolve_interaction(&mut self, answer: InteractionAnswer) -> Result<(), String> {
        let output = self
            .sessions
            .bridge(&answer.thread)?
            .resolve(&answer.request_id, &answer.resolution)?;
        self.sessions.apply(&answer.thread, output)
    }

    fn models(&mut self) -> Result<Reply<Vec<ModelInfo>>, String> {
        self.probe(&[models::request()], models::probe())
    }

    fn commands(&mut self, cwd: Option<String>) -> Result<Reply<Vec<AgentCommand>>, String> {
        self.probe_in(cwd, &commands::requests(), commands::probe())
    }

    fn skills(&mut self, cwd: Option<String>) -> Result<Reply<Vec<AgentSkill>>, String> {
        self.probe_in(cwd, &skills::requests(), skills::probe())
    }

    fn rate_limits(&mut self) -> Result<Reply<RateLimits>, String> {
        self.probe(&[limits::probe_request()], limits::probe())
    }
}

impl ClaudeCode {
    /// Ask a short-lived `claude` process one question.
    fn probe<T>(
        &mut self,
        stdin: &[String],
        parser: probe::ControlProbe,
    ) -> Result<Reply<T>, String> {
        self.probe_in(None, stdin, parser)
    }

    /// Ask the question of a process started in `cwd`, when given: Claude Code
    /// finds a project's own skills (`.claude/skills`) where it runs.
    fn probe_in<T>(
        &mut self,
        cwd: Option<String>,
        stdin: &[String],
        parser: probe::ControlProbe,
    ) -> Result<Reply<T>, String> {
        let options = process::SpawnOptions {
            program: PROGRAM.into(),
            args: probe::ARGS.iter().map(|arg| (*arg).to_owned()).collect(),
            env: Vec::new(),
            cwd,
        };
        Ok(Reply::Later(self.probes.start(&options, stdin, Box::new(parser))?))
    }
}

/// Asks Claude Code for its task tools.
const TODO_TOOLS: &str = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

/// The setting that turns the task tools on for models that go without them.
const TODO_TOOLS_SETTING: &str = "todo-tools";

fn todo_tools_field() -> SettingField {
    SettingField {
        id: TODO_TOOLS_SETTING.into(),
        label: "Task list tools".into(),
        description: Some(
            "Give the agent its task tools (TaskCreate, TaskUpdate) even with models that go \
             without them, Claude 5 and later, so that qcc can show its task list. Sets \
             CLAUDE_CODE_ENABLE_TODO_TOOLS=1 unless the environment sets it already. Takes \
             effect for sessions started afterwards."
                .into(),
        ),
        kind: SettingKind::Flag,
        default: Some("false".into()),
    }
}

fn tasks_key(session: &str) -> String {
    format!("tasks/{session}")
}

/// The task list saved for a session; an empty one when there is none.
fn load_tasks(session: &str) -> Tasks {
    match kv::get(&tasks_key(session)) {
        Ok(Some(saved)) => Tasks::from_json(&String::from_utf8_lossy(&saved)),
        Ok(None) => Tasks::default(),
        Err(error) => {
            log::warn(format!("cannot read the task list of session {session}: {error}"));
            Tasks::default()
        }
    }
}

impl ClaudeCode {
    /// Keep the task lists that changed, so a session that resumes goes on with them.
    fn save_tasks(&mut self) {
        for (thread, bridge) in self.sessions.bridges_mut() {
            if let Some((session, tasks)) = bridge.tasks_to_save()
                && let Err(error) = kv::put(&tasks_key(&session), tasks.as_bytes())
            {
                log::warn(format!("thread {thread}: cannot save the task list: {error}"));
            }
        }
    }
}

impl Plugin for ClaudeCode {
    fn providers(&mut self) -> Vec<&mut dyn Provider> {
        vec![self]
    }

    fn settings(&self) -> Vec<SettingField> {
        vec![todo_tools_field()]
    }

    fn on_settings(&mut self, values: Vec<(String, String)>) {
        self.todo_tools =
            values.iter().any(|(id, value)| id == TODO_TOOLS_SETTING && value == "true");
    }

    fn on_process(&mut self, event: ProcessEvent) {
        if let Some(event) = self.probes.on_process(event) {
            self.sessions.on_process(event);
            self.save_tasks();
        }
    }

    fn on_timer(&mut self, timer: u64) {
        if !self.probes.on_timer(timer) {
            self.sessions.on_timer(timer);
        }
    }
}

qcc_plugin_sdk::export_plugin!(ClaudeCode);
