//! Agent Client Protocol provider: one bridge for every agent that speaks ACP over stdio. Each
//! agent in [`AGENTS`] is its own provider; they differ only in what [`Agent`] says of them. The
//! dialect lives in the pure [`bridge`].

pub mod bridge;
pub mod catalog;
pub mod models;
pub mod opencode;

use std::collections::HashMap;

use qcc_plugin_sdk::prelude::*;
use qcc_plugin_sdk::stdio::{ProbeParser, Probes, Sessions, exit_reason};

use bridge::{Bridge, Config, McpStdioBridge, Prompt};
use catalog::{Catalog, Fs, Location, Place};

struct Agent {
    id: &'static str,
    name: &'static str,
    program: &'static str,
    args: &'static [&'static str],
    /// The arguments that make it print its version, for what has to be decided before a session
    /// can tell it: how to list the models, the rules of `permission_env`.
    version_args: Option<&'static [&'static str]>,
    /// How to list its models without a session, by its major version (`None`: not known).
    models: Option<fn(Option<u64>) -> models::ModelsListing>,
    /// The modes qcc offers. The bridge answers the agent's permission requests by the mode;
    /// `permission_env` makes the agent ask about what the mode wants asked.
    permission_modes: &'static [PermissionMode],
    /// Sets the agent's own rules for a mode in its environment, for its major version as last
    /// learned; returns a warning for the user.
    permission_env: Option<PermissionEnv>,
    /// The variable that sets the password of the agent's local server, given a fresh random one
    /// per process: other programs on the machine must not drive the agent through it.
    server_password_env: Option<&'static str>,
    /// For an agent whose prompt `usage` counts only the turn's last model request, in versions
    /// whose major (of `agentInfo.version`) is below `before`: how to read what the whole session
    /// spent.
    session_usage: Option<SessionUsage>,
    /// ACP's `session/fork` takes no point: it copies the whole session as it is now.
    fork: bool,
    /// The prompt that makes the agent compact its context (ACP has no request for it). `None`:
    /// it cannot.
    compact_command: Option<&'static str>,
    /// How the titles of the sessions it has not named yet start.
    untitled_prefix: Option<&'static str>,
    icon: Option<&'static str>,
    /// For listing skills and commands without a session.
    catalog: Option<&'static Catalog>,
}

/// As opencode's docs (opencode.ai/docs/skills, /docs/commands) say it finds them, what wins
/// first. opencode also looks in parent folders; qcc reads only the working directory. Home
/// folders must be named in `home-files` in `plugin.toml`.
const OPENCODE_CATALOG: Catalog = Catalog {
    skills: &[
        Location { place: Place::Project, path: ".opencode/skills" },
        Location { place: Place::Project, path: ".opencode/skill" },
        Location { place: Place::Home, path: ".config/opencode/skills" },
        Location { place: Place::Home, path: ".config/opencode/skill" },
        Location { place: Place::Project, path: ".agents/skills" },
        Location { place: Place::Home, path: ".agents/skills" },
        Location { place: Place::Project, path: ".claude/skills" },
        Location { place: Place::Home, path: ".claude/skills" },
    ],
    commands: &[
        Location { place: Place::Project, path: ".opencode/commands" },
        Location { place: Place::Project, path: ".opencode/command" },
        Location { place: Place::Home, path: ".config/opencode/commands" },
        Location { place: Place::Home, path: ".config/opencode/command" },
    ],
    configs: &[
        Location { place: Place::Project, path: "opencode.json" },
        Location { place: Place::Project, path: "opencode.jsonc" },
        Location { place: Place::Home, path: ".config/opencode/opencode.json" },
        Location { place: Place::Home, path: ".config/opencode/opencode.jsonc" },
    ],
    // What `available_commands_update` lists besides the files (opencode 1.19 and 2.0; 1.19 runs
    // `compact` too without listing it).
    builtin: &[
        ("init", "guided AGENTS.md setup", None),
        (
            "review",
            "review changes [commit|branch|pr], defaults to uncommitted",
            Some("[commit|branch|pr]"),
        ),
        ("compact", "Compact the session", None),
    ],
};

struct HostFs {
    cwd: Option<String>,
}

impl HostFs {
    fn root(&self, place: Place) -> Option<files::Root> {
        match place {
            Place::Home => Some(files::Root::Home),
            Place::Project => self.cwd.clone().map(files::Root::WorkingDir),
        }
    }
}

impl Fs for HostFs {
    fn list(&self, place: Place, dir: &str) -> Vec<String> {
        let Some(root) = self.root(place) else { return Vec::new() };
        files::list(&root, dir).unwrap_or_else(|error| {
            log::debug(format!("cannot list {dir}: {error}"));
            Vec::new()
        })
    }

    fn read(&self, place: Place, path: &str) -> Option<String> {
        let root = self.root(place)?;
        files::read(&root, path).ok().flatten()
    }
}

type PermissionEnv = fn(PermissionMode, Option<u64>, &mut Vec<(String, String)>) -> Option<String>;

struct SessionUsage {
    before: u64,
    /// Followed by the session id; prints what `parse` reads.
    args: &'static [&'static str],
    parse: fn(&[u8]) -> Result<TokenUsage, String>,
}

/// Adding an ACP agent is one line here plus its executable in `plugin.toml`.
const AGENTS: &[Agent] = &[Agent {
    id: "opencode",
    name: "opencode",
    program: "opencode",
    args: &["acp"],
    version_args: Some(&["--version"]),
    models: Some(opencode::models_listing),
    // Ask and Full only: Auto needs a reviewer opencode does not have, and read-only and
    // accept-edits are not worth their rules.
    permission_modes: &[PermissionMode::Ask, PermissionMode::Full],
    permission_env: Some(opencode::apply_rules),
    server_password_env: Some("OPENCODE_SERVER_PASSWORD"),
    // 2.0 counts the whole turn.
    session_usage: Some(SessionUsage {
        before: 2,
        args: &["export"],
        parse: opencode::exported_usage,
    }),
    fork: true,
    compact_command: Some("/compact"),
    untitled_prefix: Some("New session - "),
    icon: Some(include_str!("../icons/opencode.svg")),
    catalog: Some(&OPENCODE_CATALOG),
}];

#[derive(Default)]
struct Acp {
    providers: Vec<AcpProvider>,
}

struct AcpProvider {
    agent: &'static Agent,
    sessions: Sessions<Bridge>,
    probes: Probes,
    /// Filled by the model listing, read by the sessions.
    models: models::ModelTable,
    /// Each session's environment, for the programs run about it.
    envs: HashMap<String, Vec<(String, String)>>,
    /// Running `session_usage` reads by process: the thread and the output so far.
    usage_reads: HashMap<u64, (String, Vec<u8>)>,
    /// The agent's major version, once a version read or a session told it.
    version: Option<u64>,
    /// Running version reads by process: the output so far. Each is a model listing's first step
    /// (a fraction of a second); the listing answers the request deferred with the read's process
    /// id.
    version_reads: HashMap<u64, Vec<u8>>,
}

impl Provider for AcpProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: self.agent.id.into(),
            name: self.agent.name.into(),
            icon: self.agent.icon.map(Into::into),
            capabilities: ProviderCapabilities {
                resume: true,
                // The protocol has no way to add input to a running prompt.
                steer: false,
                permission_modes: self.agent.permission_modes.to_vec(),
                // ACP has no way to turn a server off; qcc's are left out instead.
                mcp_live: false,
                compact: self.agent.compact_command.is_some(),
                // Read from the agent's folders: ACP tells them only in a session.
                list_skills: self.agent.catalog.is_some(),
                list_commands: self.agent.catalog.is_some(),
                context_usage: false,
                // As images when the agent and the model say they take them, by path otherwise.
                images: true,
                rate_limits: false,
                // `session/fork` copies the whole session: only from its latest turn.
                fork: if self.agent.fork { ForkSupport::Latest } else { ForkSupport::None },
                // opencode keeps no memory of its own between sessions.
                native_memory: NativeMemory::None,
                read_native_memory: false,
            },
        }
    }

    fn start(&mut self, start: SessionStart) -> Result<SessionStarted, String> {
        let context = session_context(&start);
        let mut env = start.env;
        let mut warnings = Vec::new();
        if let (Some(mode), Some(apply)) = (start.permission_mode, self.agent.permission_env) {
            warnings.extend(apply(mode, self.version, &mut env));
        }
        if let Some(name) = self.agent.server_password_env {
            env.retain(|(set, _)| set != name);
            env.push((name.to_owned(), password()?));
        }
        let process = process::spawn(&process::SpawnOptions {
            program: self.agent.program.into(),
            args: self.agent.args.iter().map(|arg| (*arg).to_owned()).collect(),
            env: env.clone(),
            cwd: Some(start.cwd.clone()),
        })?;
        let mcp_stdio = mcp_stdio_bridge(&env);
        self.envs.insert(start.thread.clone(), env);
        let (bridge, handshake) = Bridge::new(Config {
            agent: self.agent.name,
            cwd: start.cwd,
            model: start.model,
            effort: start.effort,
            resume: start.resume.clone(),
            fork: start.fork_at.is_some(),
            mode: start.permission_mode,
            // ACP has no extra directories: the agent is told of them instead.
            context,
            mcp_servers: start.mcp_servers,
            mcp_stdio,
            compact_command: self.agent.compact_command,
            untitled_prefix: self.agent.untitled_prefix,
            models: self.models.clone(),
            last_request_usage_before: self.agent.session_usage.as_ref().map(|usage| usage.before),
        });
        self.sessions.insert(&start.thread, process, bridge);

        deltas::emit(&start.thread, &[Delta::SessionReset])?;
        let warnings: Vec<Delta> = warnings.into_iter().map(Delta::ProviderWarning).collect();
        deltas::emit(&start.thread, &warnings)?;
        self.sessions.apply(&start.thread, handshake)?;
        if let Some(prompt) = &start.prompt {
            // Held by the bridge until the agent finished its handshake.
            let prompt = Prompt {
                text: prompt.clone(),
                notes: start.prompt_notes,
                attachments: start.prompt_attachments,
            };
            self.sessions.run(&start.thread, |bridge| bridge.prompt_with(prompt))?;
        }
        // A new session or fork is named by the agent after the handshake; the bridge reports it
        // with `session-identity`.
        Ok(SessionStarted { provider_session: start.resume.filter(|_| start.fork_at.is_none()) })
    }

    fn input(&mut self, input: ThreadInput) -> Result<(), String> {
        let prompt =
            Prompt { text: input.text, notes: input.notes, attachments: input.attachments };
        self.sessions.run(&input.thread, |bridge| bridge.prompt_with(prompt))
    }

    fn compact(&mut self, thread: String) -> Result<(), String> {
        self.sessions.run(&thread, Bridge::compact)
    }

    fn interrupt(&mut self, thread: String) -> Result<(), String> {
        let Ok(bridge) = self.sessions.bridge(&thread) else { return Ok(()) };
        let output = bridge.interrupt();
        self.sessions.apply(&thread, output)
    }

    fn stop(&mut self, thread: String) -> Result<(), String> {
        self.envs.remove(&thread);
        let Some(mut bridge) = self.sessions.kill(&thread) else { return Ok(()) };
        deltas::emit(&thread, &bridge.stopped())
    }

    fn resolve_interaction(&mut self, answer: InteractionAnswer) -> Result<(), String> {
        let bridge = self.sessions.bridge(&answer.thread)?;
        let output = bridge.resolve(&answer.request_id, &answer.resolution)?;
        self.sessions.apply(&answer.thread, output)
    }

    fn skills(&mut self, cwd: Option<String>) -> Result<Reply<Vec<AgentSkill>>, String> {
        let Some(catalog) = self.agent.catalog else { return Ok(Reply::Now(Vec::new())) };
        let project = cwd.is_some();
        Ok(Reply::Now(catalog.skills(&HostFs { cwd }, project)))
    }

    fn commands(&mut self, cwd: Option<String>) -> Result<Reply<Vec<AgentCommand>>, String> {
        let Some(catalog) = self.agent.catalog else { return Ok(Reply::Now(Vec::new())) };
        let project = cwd.is_some();
        Ok(Reply::Now(catalog.commands(&HostFs { cwd }, project)))
    }

    fn models(&mut self) -> Result<Reply<Vec<ModelInfo>>, String> {
        if self.agent.models.is_none() {
            return Ok(Reply::Now(Vec::new()));
        }
        // Read every time: the agent may have been upgraded since it was last listed.
        if let Some(args) = self.agent.version_args {
            let process = process::spawn(&self.options(args))?;
            if let Err(error) = process::close_stdin(process) {
                let _ = process::kill(process);
                return Err(error);
            }
            self.version_reads.insert(process, Vec::new());
            return Ok(Reply::Later(process));
        }
        let (options, probe) = self.models_probe();
        Ok(Reply::Later(self.probes.start(&options, &[], probe)?))
    }
}

impl AcpProvider {
    fn options(&self, args: &[&str]) -> process::SpawnOptions {
        process::SpawnOptions {
            program: self.agent.program.into(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
            env: Vec::new(),
            cwd: None,
        }
    }

    /// The model listing for the version known now.
    fn models_probe(&self) -> (process::SpawnOptions, Box<dyn ProbeParser>) {
        let listing = self.agent.models.map(|listing| listing(self.version));
        let (args, format) = listing
            .map_or((&[][..], models::Format::Lines), |listing| (listing.args, listing.format));
        (self.options(args), models::probe(format, self.agent.name, self.models.clone()))
    }

    /// A process event of a version read; returns it back when it is not one. When the read ends,
    /// the model listing it was for starts.
    fn on_version_read(&mut self, event: ProcessEvent) -> Option<ProcessEvent> {
        let Some(output) = self.version_reads.get_mut(&event.process()) else {
            return Some(event);
        };
        match event {
            ProcessEvent::Stdout { data, .. } => output.extend_from_slice(&data),
            ProcessEvent::Stderr { .. } => {}
            ProcessEvent::Exit { process, code } => {
                let output = self.version_reads.remove(&process)?;
                let major = models::major_version(&String::from_utf8_lossy(&output));
                match (code, major) {
                    (Some(0), Some(major)) => self.version = Some(major),
                    // The listing for older versions is tried; its own error says more.
                    _ => log::warn(format!(
                        "cannot tell the version of {} (exit {code:?})",
                        self.agent.name
                    )),
                }
                let (options, probe) = self.models_probe();
                if let Err(error) = self.probes.start_answering(process, &options, &[], probe) {
                    let _ = completions::complete(process, Err(&error));
                }
            }
        }
        None
    }

    /// Sessions tell the agent's version in their handshake; the next session's rules use it.
    fn learn_version(&mut self) {
        let told = self.sessions.bridges_mut().find_map(|(_, bridge)| bridge.agent_major());
        if told.is_some() {
            self.version = told;
        }
    }

    /// Start reading what the sessions that asked for it spent.
    fn read_usage(&mut self) {
        let Some(usage) = &self.agent.session_usage else { return };
        let asked: Vec<(String, String)> = self
            .sessions
            .bridges_mut()
            .filter_map(|(thread, bridge)| Some((thread.to_owned(), bridge.take_usage_read()?)))
            .collect();
        for (thread, session) in asked {
            let mut args: Vec<String> = usage.args.iter().map(|arg| (*arg).to_owned()).collect();
            args.push(session);
            let options = process::SpawnOptions {
                program: self.agent.program.into(),
                args,
                env: self.envs.get(&thread).cloned().unwrap_or_default(),
                cwd: None,
            };
            let started = process::spawn(&options).and_then(|process| {
                process::close_stdin(process)?;
                Ok(process)
            });
            match started {
                Ok(process) => {
                    self.usage_reads.insert(process, (thread, Vec::new()));
                }
                Err(error) => self.usage_read(&thread, Err(error)),
            }
        }
    }

    /// A process event of a usage read; returns it back when it is not one.
    fn on_usage_read(&mut self, event: ProcessEvent) -> Option<ProcessEvent> {
        let Some((_, output)) = self.usage_reads.get_mut(&event.process()) else {
            return Some(event);
        };
        match event {
            ProcessEvent::Stdout { data, .. } => output.extend_from_slice(&data),
            ProcessEvent::Stderr { .. } => {}
            ProcessEvent::Exit { process, code } => {
                let (thread, output) = self.usage_reads.remove(&process)?;
                let parse = self.agent.session_usage.as_ref().map(|usage| usage.parse);
                let read = match (code, parse) {
                    (Some(0), Some(parse)) => parse(&output),
                    _ => Err(exit_reason(self.agent.name, code, None)),
                };
                self.usage_read(&thread, read);
            }
        }
        None
    }

    fn usage_read(&mut self, thread: &str, read: Result<TokenUsage, String>) {
        if let Err(error) = &read {
            log::warn(format!("cannot read what the session of {thread} spent: {error}"));
        }
        let Ok(bridge) = self.sessions.bridge(thread) else { return };
        let deltas = bridge.session_usage(read.ok());
        if let Err(error) = deltas::emit(thread, &deltas) {
            log::warn(format!("cannot report usage of {thread}: {error}"));
        }
    }
}

/// A fresh random password, as hex.
/// `qcc mcp connect` for an agent that takes only stdio MCP servers, from the variables
/// qcc gives every session: the CLI (`QCC_BIN`, else `qcc` on the `PATH`), the daemon's
/// socket and the thread. `None` without a socket to reach.
fn mcp_stdio_bridge(env: &[(String, String)]) -> Option<McpStdioBridge> {
    let value = |name: &str| env.iter().rev().find(|(set, _)| set == name).map(|(_, v)| v.clone());
    let socket = value("QCC_SOCKET")?;
    let mut bridge_env = vec![("QCC_SOCKET".to_owned(), socket)];
    if let Some(thread) = value("QCC_THREAD_ID") {
        bridge_env.push(("QCC_THREAD_ID".to_owned(), thread));
    }
    Some(McpStdioBridge {
        program: value("QCC_BIN").unwrap_or_else(|| "qcc".to_owned()),
        env: bridge_env,
    })
}

fn password() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes)
        .map_err(|error| format!("no randomness for a password: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

impl Plugin for Acp {
    fn providers(&mut self) -> Vec<&mut dyn Provider> {
        if self.providers.is_empty() {
            self.providers = AGENTS
                .iter()
                .map(|agent| AcpProvider {
                    agent,
                    sessions: Sessions::default(),
                    probes: Probes::default(),
                    models: models::ModelTable::default(),
                    envs: HashMap::new(),
                    usage_reads: HashMap::new(),
                    version: None,
                    version_reads: HashMap::new(),
                })
                .collect();
        }
        self.providers.iter_mut().map(|provider| provider as &mut dyn Provider).collect()
    }

    fn on_process(&mut self, mut event: ProcessEvent) {
        for provider in &mut self.providers {
            let unclaimed = provider
                .probes
                .on_process(event)
                .and_then(|event| provider.on_usage_read(event))
                .and_then(|event| provider.on_version_read(event));
            match unclaimed {
                Some(unclaimed) => event = unclaimed,
                None => return,
            }
        }
        let process = event.process();
        if let Some(provider) = self.providers.iter_mut().find(|p| p.sessions.owns(process)) {
            provider.sessions.on_process(event);
            provider.learn_version();
            provider.read_usage();
        }
    }

    fn on_timer(&mut self, timer: u64) {
        for provider in &mut self.providers {
            if provider.probes.on_timer(timer) {
                return;
            }
        }
    }
}

qcc_plugin_sdk::export_plugin!(Acp);
