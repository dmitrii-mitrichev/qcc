//! `qcc remote`: the app in a browser on another device of the local network.

use std::io::IsTerminal as _;
use std::process::ExitCode;

use clap::Subcommand;
use qcc_client::Client;
use qcc_client::protocol::methods::{
    Empty, RemoteDevice, RemoteDisable, RemoteEnable, RemoteEnableParams, RemotePair,
    RemotePairParams, RemoteRevoke, RemoteRevokeParams, RemoteStatus, RemoteStatusResult,
};
use qrcode::{Color, QrCode};

use crate::secret::local_time;
use crate::{out, print_json};

#[derive(Subcommand)]
pub(crate) enum RemoteCommand {
    /// Whether remote access is on, its address, and the paired devices.
    Status,
    /// Serve the app and the daemon's API to the local network, over plain HTTP: only
    /// for a network you trust. Stays on across restarts until `disable`.
    Enable {
        /// The address to listen on, `ip:port` or an IP for port 7470 [default: the
        /// one set before, else this computer's address in the local network].
        #[arg(long, value_name = "ADDR")]
        listen: Option<String>,
        /// A name the app is also opened by besides IP addresses (`pc.lan`); repeatable,
        /// replaces the names set before.
        #[arg(long = "host", value_name = "NAME")]
        hosts: Vec<String>,
        /// The IP address of a reverse proxy in front of the gateway whose
        /// `X-Forwarded-For` tells the device's address; repeatable, replaces the ones set
        /// before. Without it every device behind a proxy has the proxy's address.
        #[arg(long = "trusted-proxy", value_name = "IP")]
        trusted_proxies: Vec<String>,
        /// The address devices open the app by, such as a reverse proxy's
        /// (`https://qcc.home.example`): pairing links lead there, and its host name is
        /// allowed as with `--host` [default: the one set before, else the gateway's own].
        #[arg(long, value_name = "URL")]
        url: Option<String>,
        /// Forget the public address set before: links lead to the gateway's own again.
        #[arg(long, conflicts_with = "url")]
        no_url: bool,
    },
    /// Stop serving the network and close the devices' connections. They stay paired.
    Disable,
    /// Pair a device: print a QR code and a link that open the app with a new token.
    Pair {
        /// What to call the device [default: Device N].
        #[arg(long)]
        name: Option<String>,
        /// The address the link leads to this once [default: the one set with
        /// `enable --url`, else the gateway's own].
        #[arg(long, value_name = "URL")]
        url: Option<String>,
        /// Print the link only.
        #[arg(long)]
        no_qr: bool,
    },
    /// List the paired devices.
    Devices,
    /// Revoke a device's token: it is disconnected and cannot connect again.
    Revoke {
        /// The device's id or name.
        device: String,
    },
}

pub(crate) async fn run(
    client: &Client,
    command: RemoteCommand,
    json: bool,
) -> anyhow::Result<ExitCode> {
    match command {
        RemoteCommand::Status => {
            let status = client.call::<RemoteStatus>(Empty {}).await?;
            if json {
                print_json(&status)?;
            } else {
                print_status(&status);
            }
        }
        RemoteCommand::Enable { listen, hosts, trusted_proxies, url, no_url } => {
            let hosts = (!hosts.is_empty()).then_some(hosts);
            let trusted_proxies = (!trusted_proxies.is_empty()).then_some(trusted_proxies);
            let public_url = if no_url { Some(String::new()) } else { url };
            let params = RemoteEnableParams { listen, hosts, trusted_proxies, public_url };
            let status = client.call::<RemoteEnable>(params).await?;
            if json {
                print_json(&status)?;
            } else {
                print_status(&status);
                out("");
                out("Traffic is not encrypted: keep this to a network you trust.");
                out("Pair a phone with `qcc remote pair`.");
            }
        }
        RemoteCommand::Disable => {
            let status = client.call::<RemoteDisable>(Empty {}).await?;
            if json {
                print_json(&status)?;
            } else {
                out("Remote access is off.");
            }
        }
        RemoteCommand::Pair { name, url, no_qr } => {
            let paired = client.call::<RemotePair>(RemotePairParams { name, url }).await?;
            if json {
                print_json(&paired)?;
                return Ok(ExitCode::SUCCESS);
            }
            let device = &paired.device;
            out(format!("Paired {} ({}).", device.name, device.id));
            match &paired.url {
                Some(url) => {
                    if !no_qr {
                        out("");
                        out(qr(url)?);
                    }
                    out("Scan the code with the phone's camera, or open:");
                    out(format!("  {url}"));
                    out("");
                    out("The link holds the device's token: do not share it. Revoke it with");
                    out(format!("`qcc remote revoke {}`.", device.id));
                }
                None => {
                    out("Remote access is off, so there is no link yet: turn it on with");
                    out("`qcc remote enable`, then open the app and enter this token:");
                    out(format!("  {}", paired.token));
                }
            }
        }
        RemoteCommand::Devices => {
            let status = client.call::<RemoteStatus>(Empty {}).await?;
            if json {
                print_json(&status.devices)?;
            } else if status.devices.is_empty() {
                out("No devices are paired; pair one with `qcc remote pair`.");
            } else {
                print_devices(&status.devices);
            }
        }
        RemoteCommand::Revoke { device } => {
            let status = client.call::<RemoteRevoke>(RemoteRevokeParams { device }).await?;
            if json {
                print_json(&status)?;
            } else {
                out("Revoked.");
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn print_status(status: &RemoteStatusResult) {
    let state = match (status.enabled, &status.address) {
        (false, _) => "off".to_owned(),
        (true, Some(address)) => format!("on, listening on {address}"),
        (true, None) => "on, not listening".to_owned(),
    };
    out(format!("Remote access: {state}"));
    if let Some(error) = &status.error {
        out(format!("  error: {error}"));
    }
    match (&status.url, &status.public_url) {
        (Some(url), _) => out(format!("  app: {url}")),
        (None, Some(public)) => out(format!("  app: {public} (once the gateway listens)")),
        (None, None) => {}
    }
    let listen = status.listen.as_deref().unwrap_or("this computer's address in the local network");
    out(format!("  listen: {listen}"));
    if !status.hosts.is_empty() {
        out(format!("  host names: {}", status.hosts.join(", ")));
    }
    if !status.trusted_proxies.is_empty() {
        out(format!("  trusted proxies: {}", status.trusted_proxies.join(", ")));
    }
    match &status.web_dir {
        Some(dir) => out(format!("  browser app: {dir}")),
        None => out("  browser app: not found (start qccd with --web-dir); only the API is served"),
    }
    if status.devices.is_empty() {
        out("Devices: none");
    } else {
        out("Devices:");
        print_devices(&status.devices);
    }
}

fn print_devices(devices: &[RemoteDevice]) {
    for device in devices {
        let seen = match (device.last_seen_at, &device.last_address) {
            (Some(at), Some(address)) => format!("last seen {} from {address}", local_time(at)),
            (Some(at), None) => format!("last seen {}", local_time(at)),
            _ => "never connected".to_owned(),
        };
        out(format!(
            "  {}  {}  paired {}, {seen}",
            device.id,
            device.name,
            local_time(device.created_at)
        ));
    }
}

/// The code in half blocks, two rows of modules a line. On a terminal it is drawn
/// black on white whatever the terminal's colors, as cameras expect.
fn qr(text: &str) -> anyhow::Result<String> {
    const QUIET: usize = 2;
    let code = QrCode::new(text.as_bytes())?;
    let width = code.width();
    let colors = code.to_colors();
    let dark = |x: usize, y: usize| -> bool {
        let inside = (QUIET..QUIET + width).contains(&x) && (QUIET..QUIET + width).contains(&y);
        inside && colors[(y - QUIET) * width + (x - QUIET)] == Color::Dark
    };
    let size = width + 2 * QUIET;
    let ansi = std::io::stdout().is_terminal();
    let mut drawn = String::new();
    for y in (0..size).step_by(2) {
        if ansi {
            // Black on bright white.
            drawn.push_str("\x1b[30;107m");
        }
        for x in 0..size {
            let (top, bottom) = (dark(x, y), dark(x, y + 1));
            drawn.push(match (top, bottom) {
                (true, true) => '█',
                (true, false) => '▀',
                (false, true) => '▄',
                (false, false) => ' ',
            });
        }
        if ansi {
            drawn.push_str("\x1b[0m");
        }
        drawn.push('\n');
    }
    Ok(drawn)
}
