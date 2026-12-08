use std::collections::BTreeMap;
use std::process::ExitCode;

use anyhow::{Context, bail};
use clap::Subcommand;
use qcc_client::Client;
use qcc_client::protocol::methods::{
    Empty, McpAuthState, McpLogin, McpLoginFinish, McpLoginFinishParams, McpLoginParams, McpLogout,
    McpLogoutParams, McpOAuth, McpProbe, McpProbeParams, McpServerSettings, McpStatus,
    McpTokenAuthMethod, SettingsGet, SettingsResult, SettingsSet, SettingsSetParams,
};
use qcc_domain::McpTransport;

use crate::{out, print_json};

#[derive(Subcommand)]
pub(crate) enum McpCommand {
    /// The MCP servers qcc gives agents, whether each is on, and whether qcc is
    /// signed in to those that sign in.
    List,
    /// Add an MCP server, or replace the one of that name. Either a program the agent
    /// starts (`qcc mcp add docs -- npx -y docs-mcp`) or an HTTP server
    /// (`qcc mcp add docs --url https://…/mcp`). Sessions started from now on get it.
    ///
    /// An HTTP server that answers with 401 signs in with OAuth: qcc signs in to it
    /// once (`qcc mcp login`) and agents reach it through the daemon, which adds the
    /// token. `--oauth` and `--no-oauth` decide without asking the server.
    Add {
        /// Letters, digits, `_` and `-`.
        name: String,
        /// The server's streamable HTTP endpoint.
        #[arg(long, conflicts_with_all = ["command", "env"])]
        url: Option<String>,
        /// A header the agent sends to an HTTP server: NAME=VALUE. Repeatable.
        #[arg(long = "header", value_name = "NAME=VALUE", requires = "url")]
        headers: Vec<String>,
        /// Sign in to the HTTP server with OAuth, whatever it answers now.
        #[arg(long, requires = "url", conflicts_with = "no_oauth")]
        oauth: bool,
        /// Give agents the HTTP server as it is, without asking whether it signs in.
        #[arg(long, requires = "url")]
        no_oauth: bool,
        /// A client registered by hand with the server's authorization server, for
        /// one that does not register clients itself. Register it with the redirect
        /// URI `qcc mcp login` prints, or give the one the provider fixed with
        /// --redirect-uri. Implies --oauth.
        #[arg(long, requires = "url", conflicts_with = "no_oauth")]
        client_id: Option<String>,
        /// The global qcc secret that holds the client's secret, for a confidential
        /// client (`qcc secret set NAME --global`).
        #[arg(long, value_name = "SECRET", requires = "client_id")]
        client_secret_from: Option<String>,
        /// The scopes to ask for, separated by spaces, instead of those the server
        /// names. Implies --oauth.
        #[arg(long, requires = "url", conflicts_with = "no_oauth")]
        scopes: Option<String>,
        /// Where the authorization server sends the browser back, instead of the
        /// daemon's own address: for a client whose redirect URI the provider fixed.
        /// On this machine over plain http (`http://localhost:3000/callback`) qcc
        /// listens there while signing in; anywhere else, sign in with
        /// `qcc mcp login --paste`. Implies --oauth.
        #[arg(long, value_name = "URI", requires = "url", conflicts_with = "no_oauth")]
        redirect_uri: Option<String>,
        /// How the client proves itself at the token endpoint: client_secret_basic
        /// (the secret in an Authorization header), client_secret_post (in the form)
        /// or none. Without it qcc follows the client's registration, else tries
        /// client_secret_basic, then client_secret_post, and remembers which one the
        /// server took. Implies --oauth.
        #[arg(long, value_name = "METHOD", requires = "url", conflicts_with = "no_oauth")]
        token_auth_method: Option<McpTokenAuthMethod>,
        /// A variable the server program sees: NAME=VALUE. Repeatable.
        #[arg(long = "env", value_name = "NAME=VALUE")]
        env: Vec<String>,
        /// The program to start and its arguments, after `--`.
        #[arg(last = true, value_name = "COMMAND")]
        command: Vec<String>,
    },
    /// Remove an MCP server.
    Remove { name: String },
    /// Give agents a server that was turned off.
    Enable { name: String },
    /// Keep a server in the settings but give it to no session.
    Disable { name: String },
    /// Sign in to an HTTP server with OAuth: opens the authorization page in the
    /// browser and waits for it to come back to the daemon. Sessions get the server
    /// once signed in, running ones too where the agent allows.
    ///
    /// The browser comes back to the daemon's own address on 127.0.0.1, or to the
    /// server's --redirect-uri: qcc listens there while signing in when it is on
    /// this machine. When the browser runs on another machine than the daemon, or
    /// the redirect URI is not on this machine, use --paste and paste the address
    /// the browser ends on (the page will not load, which is fine).
    Login {
        name: String,
        /// Print the page instead of opening it, and read the address the browser
        /// was sent back to (or just the code) from stdin.
        #[arg(long)]
        paste: bool,
        /// Print the page instead of opening it; still wait for the browser.
        #[arg(long, conflicts_with = "paste")]
        no_browser: bool,
    },
    /// Forget the tokens of an HTTP server. Sessions lose it until the next login.
    Logout { name: String },
    /// Serve an HTTP server over stdio, through the daemon: for agents that take
    /// only servers they start. Each line on stdin is a JSON-RPC message; answers and
    /// the server's own messages come out on stdout, one per line. Inside a thread
    /// it goes in as that thread.
    Connect { name: String },
}

pub(crate) async fn run(
    client: &Client,
    command: McpCommand,
    json: bool,
) -> anyhow::Result<ExitCode> {
    let SettingsResult { mut settings, .. } = client.call::<SettingsGet>(Empty {}).await?;
    match command {
        McpCommand::List => {
            let auth = client.call::<McpStatus>(Empty {}).await?.servers;
            if json {
                let mut listed = serde_json::to_value(&settings.mcp_servers)?;
                for (name, status) in &auth {
                    listed[name]["auth"] = serde_json::to_value(status)?;
                }
                print_json(&listed)?;
                return Ok(ExitCode::SUCCESS);
            }
            if settings.mcp_servers.is_empty() {
                out("no MCP servers; agents get only those of their own configuration");
            }
            for (name, server) in &settings.mcp_servers {
                let what = match &server.transport {
                    McpTransport::Stdio { command, args, .. } => std::iter::once(command)
                        .chain(args)
                        .map(|word| shell_word(word))
                        .collect::<Vec<_>>()
                        .join(" "),
                    McpTransport::Http { url, .. } => url.clone(),
                };
                let off = if server.disabled { "  (off)" } else { "" };
                let signed = match auth.get(name).map(|status| status.state) {
                    None => "",
                    Some(McpAuthState::SignedIn) => "  [signed in]",
                    Some(McpAuthState::SignedOut) => "  [needs login: qcc mcp login]",
                    Some(McpAuthState::Expired) => "  [expired: qcc mcp login]",
                };
                out(format!("{name:<16} {what}{off}{signed}"));
            }
            return Ok(ExitCode::SUCCESS);
        }
        McpCommand::Add {
            name,
            url,
            headers,
            oauth,
            no_oauth,
            client_id,
            client_secret_from,
            scopes,
            redirect_uri,
            token_auth_method,
            env,
            command,
        } => {
            if let Some(uri) = &redirect_uri
                && !(uri.starts_with("http://") || uri.starts_with("https://"))
            {
                bail!("the redirect URI must start with http:// or https://");
            }
            let wants_sign_in = oauth
                || client_id.is_some()
                || scopes.is_some()
                || redirect_uri.is_some()
                || token_auth_method.is_some();
            let mut sign_in = wants_sign_in.then_some(McpOAuth {
                client_id,
                client_secret: client_secret_from,
                scopes,
                redirect_uri,
                token_auth_method,
            });
            let transport = match url {
                Some(url) => {
                    let headers = pairs(headers)?;
                    if sign_in.is_none() && !no_oauth {
                        let probe = McpProbeParams { url: url.clone(), headers: headers.clone() };
                        match client.call::<McpProbe>(probe).await {
                            Ok(probed) if probed.oauth => sign_in = Some(McpOAuth::default()),
                            Ok(_) => {}
                            Err(error) => eprintln!(
                                "cannot ask {url} whether it signs in ({error}); \
                                 added without; add it again with --oauth if it does"
                            ),
                        }
                    }
                    McpTransport::Http { url, headers }
                }
                None => {
                    let mut command = command.into_iter();
                    let Some(program) = command.next() else {
                        bail!("give the server's program after `--`, or its --url");
                    };
                    McpTransport::Stdio {
                        command: program,
                        args: command.collect(),
                        env: pairs(env)?,
                    }
                }
            };
            if sign_in.is_some() && !json {
                out(format!("{name} signs in with OAuth: run `qcc mcp login {name}`"));
            }
            settings
                .mcp_servers
                .insert(name, McpServerSettings { transport, oauth: sign_in, disabled: false });
        }
        McpCommand::Remove { name } => {
            if settings.mcp_servers.remove(&name).is_none() {
                bail!("there is no MCP server {name:?}");
            }
        }
        McpCommand::Login { name, paste, no_browser } => {
            return login(client, name, paste, no_browser, json).await;
        }
        McpCommand::Logout { name } => {
            client.call::<McpLogout>(McpLogoutParams { name: name.clone() }).await?;
            if !json {
                out(format!("signed out of {name}"));
            }
            return Ok(ExitCode::SUCCESS);
        }
        McpCommand::Connect { name } => return crate::mcp_connect::run(client, name).await,
        McpCommand::Enable { name } => switch(&mut settings.mcp_servers, &name, false)?,
        McpCommand::Disable { name } => switch(&mut settings.mcp_servers, &name, true)?,
    }
    let result = client.call::<SettingsSet>(SettingsSetParams { settings }).await?;
    if json {
        print_json(&result.settings.mcp_servers)?;
    }
    Ok(ExitCode::SUCCESS)
}

async fn login(
    client: &Client,
    name: String,
    paste: bool,
    no_browser: bool,
    json: bool,
) -> anyhow::Result<ExitCode> {
    let login = client.call::<McpLogin>(McpLoginParams { name: name.clone(), paste }).await?;
    if !paste && !login.listening {
        bail!(
            "the browser comes back to {}, which is not on this machine, so qcc cannot wait \
             for it there: run `qcc mcp login {name} --paste` and paste the address it ends on",
            login.redirect_uri
        );
    }
    let url = &login.authorization_url;
    let opened = !paste && !no_browser && open_browser(url);
    if opened {
        eprintln!("signing in to {name} in the browser; if it did not open, go to:\n\n  {url}\n");
    } else {
        eprintln!("to sign in to {name}, open:\n\n  {url}\n");
    }
    eprintln!("the browser comes back to {}", login.redirect_uri);
    let response = if paste {
        eprintln!(
            "after signing in, the browser goes to {}…, which may not load.\n\
             paste that whole address here (or just the code) and press Enter:",
            login.redirect_uri
        );
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).context("cannot read the address")?;
        Some(line.trim().to_owned())
    } else {
        eprintln!("waiting for the browser to come back…");
        None
    };
    let finish = McpLoginFinishParams { login_id: login.login_id, response };
    client.call::<McpLoginFinish>(finish).await?;
    if json {
        print_json(&serde_json::json!({ "signed_in": name }))?;
    } else {
        out(format!("signed in to {name}"));
    }
    Ok(ExitCode::SUCCESS)
}

/// Open a page in the user's browser. False if no opener could be started.
fn open_browser(url: &str) -> bool {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener)
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

/// A word as a shell would need it typed: quoted when it holds anything special.
fn shell_word(word: &str) -> String {
    let plain = !word.is_empty()
        && word.chars().all(|c| c.is_ascii_alphanumeric() || "@%+=:,./-_".contains(c));
    if plain { word.to_owned() } else { format!("'{}'", word.replace('\'', "'\\''")) }
}

fn switch(
    servers: &mut BTreeMap<String, McpServerSettings>,
    name: &str,
    disabled: bool,
) -> anyhow::Result<()> {
    let Some(server) = servers.get_mut(name) else { bail!("there is no MCP server {name:?}") };
    server.disabled = disabled;
    Ok(())
}

fn pairs(pairs: Vec<String>) -> anyhow::Result<BTreeMap<String, String>> {
    pairs
        .into_iter()
        .map(|pair| {
            let (name, value) =
                pair.split_once('=').with_context(|| format!("{pair:?} is not NAME=VALUE"))?;
            Ok((name.to_owned(), value.to_owned()))
        })
        .collect()
}
