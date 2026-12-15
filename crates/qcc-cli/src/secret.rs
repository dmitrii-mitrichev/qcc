//! `qcc secret`: values the agents use without seeing them.
//!
//! A value enters through stdin or a hidden prompt, never through an argument
//! (arguments show up in `ps` and in agents' transcripts). `exec` is the one place a
//! value leaves the daemon: into the environment of the command it runs, whose
//! output comes back with every value it was given replaced by `[secret:NAME]`.

use std::io::{IsTerminal as _, Read as _};
use std::process::ExitCode;

use anyhow::{Context, bail};
use clap::{Args, Subcommand};
use qcc_client::Client;
use qcc_client::protocol::methods::{
    Empty, SecretAnswer, SecretAnswerParams, SecretAsk, SecretAskOutcome, SecretAskParams,
    SecretDelete, SecretDeleteParams, SecretList, SecretReveal, SecretRevealParams, SecretSet,
    SecretSetParams, ThreadGet, ThreadGetParams,
};
use qcc_client::protocol::paths;
use qcc_domain::{
    InteractionId, ProjectId, REDACT_MIN_LEN, Redactor, SecretBackendKind, SecretScope,
    StreamRedactor, ThreadId,
};

use crate::project::find_project;
use crate::{out, print_json};

#[derive(Subcommand)]
pub(crate) enum SecretCommand {
    /// The secrets (never their values) and where the values are kept. Inside an
    /// agent's thread: the global ones and those of the thread's project.
    List {
        #[command(flatten)]
        scope: ScopeArgs,
    },
    /// Store a secret, or replace its value. The value is read from stdin, or asked
    /// for without echo on a terminal; one trailing newline is dropped.
    Set {
        name: String,
        #[command(flatten)]
        scope: ScopeArgs,
    },
    /// Delete a secret.
    #[command(alias = "rm")]
    Remove {
        name: String,
        #[command(flatten)]
        scope: ScopeArgs,
    },
    /// Run a command with secrets in its environment. Its stdout and stderr come
    /// back with those values replaced by `[secret:NAME]`; the exit code is the
    /// command's.
    Exec {
        /// Secrets to put in the environment, under their own names; repeat or
        /// separate with commas. A project's secret wins over a global one.
        #[arg(long = "env", value_delimiter = ',', required = true)]
        names: Vec<String>,
        #[command(flatten)]
        scope: ScopeArgs,
        /// The command and its arguments, after `--`.
        #[arg(last = true, required = true)]
        command: Vec<String>,
    },
    /// From an agent's thread: ask the user for a secret. The thread waits until
    /// the user stores a value in the app (or with `qcc secret answer`) or
    /// declines. Exits non-zero unless it was stored.
    Ask {
        name: String,
        /// What the secret is for and where the user gets it.
        #[arg(long)]
        prompt: String,
        #[command(flatten)]
        scope: ScopeArgs,
        /// The thread that asks [default: $QCC_THREAD_ID].
        #[arg(long)]
        thread: Option<String>,
    },
    /// Answer a thread's request for a secret: the value is read like `set` reads it.
    Answer {
        thread: String,
        interaction: String,
        /// Refuse to give the secret.
        #[arg(long)]
        decline: bool,
    },
}

#[derive(Args)]
#[group(multiple = false)]
pub(crate) struct ScopeArgs {
    /// A project's secret (by id or name) [default: the project of $QCC_THREAD_ID].
    #[arg(long)]
    project: Option<String>,
    /// A global secret, for every project.
    #[arg(long)]
    global: bool,
}

/// Where a secret is looked up or stored: given, or the project of the thread the
/// command runs in.
enum Place {
    Global,
    Project(ProjectId),
    Thread(ThreadId),
}

/// The thread of the agent session this runs in, if any.
pub(crate) fn current_thread() -> Option<ThreadId> {
    std::env::var(paths::THREAD_ID_ENV).ok().filter(|id| !id.is_empty()).map(ThreadId::new)
}

async fn place(client: &Client, scope: ScopeArgs) -> anyhow::Result<Place> {
    Ok(match scope {
        ScopeArgs { global: true, .. } => Place::Global,
        ScopeArgs { project: Some(project), .. } => {
            Place::Project(find_project(client, &project).await?.id)
        }
        ScopeArgs { .. } => current_thread().map_or(Place::Global, Place::Thread),
    })
}

async fn thread_project(client: &Client, thread: &ThreadId) -> anyhow::Result<Option<ProjectId>> {
    let params = ThreadGetParams { thread_id: thread.clone() };
    Ok(client.call::<ThreadGet>(params).await?.thread.project)
}

/// The one scope a secret is stored in or deleted from.
async fn scope_of(client: &Client, scope: ScopeArgs) -> anyhow::Result<SecretScope> {
    Ok(match place(client, scope).await? {
        Place::Global => SecretScope::Global,
        Place::Project(project) => SecretScope::Project { project },
        Place::Thread(thread) => match thread_project(client, &thread).await? {
            Some(project) => SecretScope::Project { project },
            None => SecretScope::Global,
        },
    })
}

/// A value from stdin, or typed without echo when stdin is a terminal.
fn read_value(name: &str) -> anyhow::Result<String> {
    let mut value = if std::io::stdin().is_terminal() {
        rpassword::prompt_password(format!("value of {name}: ")).context("cannot read the value")?
    } else {
        let mut value = String::new();
        std::io::stdin().read_to_string(&mut value).context("cannot read the value from stdin")?;
        value
    };
    if value.ends_with('\n') {
        value.pop();
        if value.ends_with('\r') {
            value.pop();
        }
    }
    if value.is_empty() {
        bail!("the value is empty");
    }
    Ok(value)
}

pub(crate) async fn run(
    client: &Client,
    command: SecretCommand,
    json: bool,
) -> anyhow::Result<ExitCode> {
    match command {
        SecretCommand::List { scope } => {
            let global_only = scope.global;
            let mut result = client.call::<SecretList>(Empty {}).await?;
            // Outside threads and without a scope given: everything.
            let visible = match place(client, scope).await? {
                Place::Global => Some(vec![SecretScope::Global]),
                Place::Project(project) => {
                    Some(vec![SecretScope::Global, SecretScope::Project { project }])
                }
                Place::Thread(thread) => {
                    let project = thread_project(client, &thread).await?;
                    let mut scopes = vec![SecretScope::Global];
                    scopes.extend(project.map(|project| SecretScope::Project { project }));
                    Some(scopes)
                }
            };
            let everything = visible.as_deref() == Some(&[SecretScope::Global][..])
                && current_thread().is_none()
                && !global_only;
            if let Some(visible) = visible.filter(|_| !everything) {
                result.secrets.retain(|secret| visible.contains(&secret.scope));
            }
            if json {
                print_json(&result)?;
                return Ok(ExitCode::SUCCESS);
            }
            let kind = match result.backend.kind {
                SecretBackendKind::Keyring => "keyring",
                SecretBackendKind::File => "file",
            };
            out(format!("values kept in: {kind} ({})", result.backend.detail));
            if result.secrets.is_empty() {
                out("no secrets");
            }
            for secret in &result.secrets {
                out(format!(
                    "{:<32} {:<24} set {}",
                    secret.name,
                    secret.scope.to_string(),
                    local_time(secret.updated_at)
                ));
            }
        }
        SecretCommand::Set { name, scope } => {
            let scope = scope_of(client, scope).await?;
            let value = read_value(&name)?;
            let result = client.call::<SecretSet>(SecretSetParams { name, scope, value }).await?;
            if json {
                print_json(&result)?;
            } else {
                out(format!("stored {} ({})", result.secret.name, result.secret.scope));
            }
        }
        SecretCommand::Remove { name, scope } => {
            let scope = scope_of(client, scope).await?;
            client.call::<SecretDelete>(SecretDeleteParams { name, scope }).await?;
            if json {
                print_json(&Empty {})?;
            }
        }
        SecretCommand::Exec { names, scope, command } => {
            let (project, thread_id) = match place(client, scope).await? {
                Place::Global => (None, None),
                Place::Project(project) => (Some(project), None),
                Place::Thread(thread) => (None, Some(thread)),
            };
            let params = SecretRevealParams { names, project, thread_id };
            let revealed = client.call::<SecretReveal>(params).await?.secrets;
            for secret in &revealed {
                if secret.value.len() < REDACT_MIN_LEN {
                    eprintln!(
                        "qcc: the value of {} is shorter than {REDACT_MIN_LEN} characters and is \
                         not hidden in the output",
                        secret.name
                    );
                }
            }
            let env: Vec<(String, String)> =
                revealed.into_iter().map(|secret| (secret.name, secret.value)).collect();
            let redactor = Redactor::new(env.iter().cloned());
            return exec(&command, env, redactor);
        }
        SecretCommand::Ask { name, prompt, scope, thread } => {
            let Some(thread_id) = thread.map(ThreadId::new).or_else(current_thread) else {
                bail!("ask from an agent's thread ($QCC_THREAD_ID), or name one with --thread");
            };
            let scope = match scope {
                ScopeArgs { global: false, project: None } => None,
                scope => Some(scope_of(client, scope).await?),
            };
            let params = SecretAskParams { thread_id, name, prompt, scope };
            let result = client.call::<SecretAsk>(params).await?;
            if json {
                print_json(&result)?;
            } else {
                match result.outcome {
                    SecretAskOutcome::Stored => out(format!(
                        "stored as {name} ({scope}); use it with: qcc secret exec --env {name} \
                         -- <command>",
                        name = result.name,
                        scope = result.scope
                    )),
                    SecretAskOutcome::Declined => {
                        out(format!("declined: the user did not give {}", result.name));
                    }
                    SecretAskOutcome::Cancelled => out(format!(
                        "cancelled: the request for {} ended before the user answered",
                        result.name
                    )),
                }
            }
            if result.outcome != SecretAskOutcome::Stored {
                return Ok(ExitCode::FAILURE);
            }
        }
        SecretCommand::Answer { thread, interaction, decline } => {
            let value = if decline { None } else { Some(read_value("the secret")?) };
            let params = SecretAnswerParams {
                thread_id: ThreadId::new(thread),
                interaction_id: InteractionId::new(interaction),
                value,
            };
            client.call::<SecretAnswer>(params).await?;
            if json {
                print_json(&Empty {})?;
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}

/// Run `command` with `env` added and its output redacted on the way through.
fn exec(
    command: &[String],
    env: Vec<(String, String)>,
    redactor: Redactor,
) -> anyhow::Result<ExitCode> {
    use std::process::{Command, Stdio};

    let (program, args) = command.split_first().context("name a command after --")?;
    let mut child = Command::new(program)
        .args(args)
        .envs(env)
        .stdin(Stdio::inherit())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("cannot run {program}"))?;
    let stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    let pumps = [
        pump(stdout, std::io::stdout(), redactor.clone()),
        pump(stderr, std::io::stderr(), redactor),
    ];
    let status = child.wait().with_context(|| format!("cannot wait for {program}"))?;
    for pump in pumps {
        let _ = pump.join();
    }
    Ok(ExitCode::from(exit_code(status)))
}

fn pump(
    mut from: impl std::io::Read + Send + 'static,
    mut to: impl std::io::Write + Send + 'static,
    redactor: Redactor,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut stream = StreamRedactor::default();
        let mut buffer = [0u8; 8192];
        loop {
            let read = match from.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            let chunk = stream.feed(&redactor, &buffer[..read]);
            if to.write_all(&chunk).and_then(|()| to.flush()).is_err() {
                // The reader is gone; keep draining so the command is not blocked.
                continue;
            }
        }
        let _ = to.write_all(&stream.finish(&redactor)).and_then(|()| to.flush());
    })
}

/// The command's own code, or 128 + the signal that ended it, as shells report.
fn exit_code(status: std::process::ExitStatus) -> u8 {
    use std::os::unix::process::ExitStatusExt as _;

    match (status.code(), status.signal()) {
        (Some(code), _) => u8::try_from(code & 0xff).unwrap_or(1),
        (None, Some(signal)) => u8::try_from((128 + signal) & 0xff).unwrap_or(1),
        (None, None) => 1,
    }
}

/// A time in the local time zone, to the minute.
pub(crate) fn local_time(ms: u64) -> String {
    let Ok(at) = jiff::Timestamp::from_millisecond(ms.cast_signed()) else {
        return ms.to_string();
    };
    at.to_zoned(jiff::tz::TimeZone::system()).strftime("%Y-%m-%d %H:%M").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_codes_are_the_commands_own() {
        let run =
            |script: &str| std::process::Command::new("sh").args(["-c", script]).status().unwrap();
        assert_eq!(exit_code(run("exit 0")), 0);
        assert_eq!(exit_code(run("exit 7")), 7);
        assert_eq!(exit_code(run("kill -TERM $$")), 128 + 15);
    }
}
