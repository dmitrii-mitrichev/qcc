//! Remote access: an HTTP gateway that serves the browser app and a WebSocket to the
//! daemon's API, for a phone in the same network. Off until the user turns it on.
//!
//! The state lives here and is driven by the core (`remote.*` methods); the gateway's
//! tasks read the devices' token hashes from a [`KeyRing`] they share with it.

mod auth;
mod gateway;

use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    RemoteDevice, RemoteEnableParams, RemotePairParams, RemotePairResult, RemoteRevokeParams,
    RemoteStatusResult,
};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;

use crate::core::Command;

pub(crate) const DEFAULT_PORT: u16 = 7470;
/// A gateway that could not start with the daemon (no network yet) tries again this often.
const RETRY_EVERY: Duration = Duration::from_secs(30);

#[derive(Debug, Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    listen: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hosts: Vec<String>,
    #[serde(default)]
    devices: Vec<StoredDevice>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredDevice {
    #[serde(flatten)]
    device: RemoteDevice,
    token_sha256: String,
}

/// The token hashes of the paired devices, as the gateway's connections see them.
/// A connection looks again whenever `changed` ticks and closes if its device is gone.
pub(crate) struct KeyRing {
    devices: RwLock<Vec<(String, String)>>,
    changed: watch::Sender<u64>,
}

impl KeyRing {
    fn new(devices: &[StoredDevice]) -> Self {
        let ring = Self { devices: RwLock::default(), changed: watch::Sender::new(0) };
        ring.set(devices);
        ring
    }

    fn set(&self, devices: &[StoredDevice]) {
        *self.devices.write().expect("the key ring is never poisoned") = devices
            .iter()
            .map(|stored| (stored.device.id.clone(), stored.token_sha256.clone()))
            .collect();
        self.changed.send_modify(|generation| *generation += 1);
    }

    fn find(&self, token: &str) -> Option<String> {
        let devices = self.devices.read().expect("the key ring is never poisoned");
        auth::find_device(token, devices.iter().map(|(id, hash)| (id.as_str(), hash.as_str())))
    }

    fn contains(&self, device: &str) -> bool {
        let devices = self.devices.read().expect("the key ring is never poisoned");
        devices.iter().any(|(id, _)| id == device)
    }
}

struct Running {
    address: SocketAddr,
    url: String,
    task: tokio::task::JoinHandle<()>,
    /// Tells the gateway's open connections to close.
    stop: watch::Sender<bool>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
        let _ = self.stop.send(true);
    }
}

pub(crate) struct Remote {
    file: PathBuf,
    stored: Stored,
    keys: Arc<KeyRing>,
    web_dir: Option<PathBuf>,
    commands: UnboundedSender<Command>,
    running: Option<Running>,
    error: Option<String>,
    /// Counts starts and stops; a retry scheduled before the latest one is dropped.
    generation: u64,
}

impl Remote {
    pub(crate) fn open(
        file: PathBuf,
        web_dir: Option<PathBuf>,
        commands: UnboundedSender<Command>,
    ) -> Self {
        let stored: Stored = crate::settings::load(&file);
        let keys = Arc::new(KeyRing::new(&stored.devices));
        let web_dir = web_dir.or_else(find_web_dir);
        Self { file, stored, keys, web_dir, commands, running: None, error: None, generation: 0 }
    }

    /// At the daemon's start: listen if the user left the gateway on.
    pub(crate) fn resume(&mut self) {
        if self.stored.enabled {
            self.start_or_retry();
        }
    }

    pub(crate) fn status(&self) -> RemoteStatusResult {
        RemoteStatusResult {
            enabled: self.stored.enabled,
            listen: self.stored.listen.clone(),
            hosts: self.stored.hosts.clone(),
            address: self.running.as_ref().map(|running| running.address.to_string()),
            url: self.running.as_ref().map(|running| running.url.clone()),
            error: self.error.clone(),
            web_dir: self
                .web_dir
                .as_ref()
                .filter(|dir| dir.join("index.html").is_file())
                .map(|dir| dir.display().to_string()),
            devices: self.stored.devices.iter().map(|stored| stored.device.clone()).collect(),
        }
    }

    pub(crate) fn enable(
        &mut self,
        params: RemoteEnableParams,
    ) -> Result<RemoteStatusResult, RpcError> {
        let listen = params.listen.or_else(|| self.stored.listen.clone());
        if let Some(listen) = &listen {
            parse_listen(listen).map_err(invalid)?;
        }
        let hosts = params.hosts.unwrap_or_else(|| self.stored.hosts.clone());
        for host in &hosts {
            if host.is_empty() || host.contains([':', '/', '@', ' ']) {
                return Err(invalid(format!("{host:?} is not a host name")));
            }
        }
        let previous = (self.stored.listen.clone(), std::mem::take(&mut self.stored.hosts));
        self.stored.listen = listen;
        self.stored.hosts = hosts;
        if let Err(error) = self.start() {
            (self.stored.listen, self.stored.hosts) = previous;
            if self.stored.enabled {
                // It was listening before: go back to that rather than stay off.
                self.start_or_retry();
            }
            return Err(RpcError::new(codes::INTERNAL_ERROR, error));
        }
        self.stored.enabled = true;
        self.save()?;
        Ok(self.status())
    }

    pub(crate) fn disable(&mut self) -> Result<RemoteStatusResult, RpcError> {
        self.stop();
        self.stored.enabled = false;
        self.save()?;
        Ok(self.status())
    }

    pub(crate) fn pair(
        &mut self,
        params: RemotePairParams,
        now: u64,
    ) -> Result<RemotePairResult, RpcError> {
        let name = match params.name.map(|name| name.trim().to_owned()) {
            Some(name) if name.is_empty() => return Err(invalid("a device needs a name")),
            Some(name) => name,
            None => self.free_name(),
        };
        let token = auth::new_token();
        let device = RemoteDevice {
            id: self.free_id(),
            name,
            created_at: now,
            last_seen_at: None,
            last_address: None,
        };
        self.stored
            .devices
            .push(StoredDevice { device: device.clone(), token_sha256: auth::token_hash(&token) });
        self.keys.set(&self.stored.devices);
        self.save()?;
        let url = self.running.as_ref().map(|running| format!("{}#pair={token}", running.url));
        Ok(RemotePairResult { device, token, url })
    }

    pub(crate) fn revoke(
        &mut self,
        params: RemoteRevokeParams,
    ) -> Result<RemoteStatusResult, RpcError> {
        let id = self.device(&params.device)?.id.clone();
        self.stored.devices.retain(|stored| stored.device.id != id);
        self.keys.set(&self.stored.devices);
        self.save()?;
        Ok(self.status())
    }

    /// A paired device by its id, or by a name only one device has.
    pub(crate) fn device(&self, name: &str) -> Result<&RemoteDevice, RpcError> {
        let devices = || self.stored.devices.iter().map(|stored| &stored.device);
        if let Some(device) = devices().find(|device| device.id == name) {
            return Ok(device);
        }
        let mut named = devices().filter(|device| device.name == name);
        match (named.next(), named.next()) {
            (Some(device), None) => Ok(device),
            _ => Err(invalid(format!("no single device is called {name:?}"))),
        }
    }

    /// A device connected: kept for the list of devices, not for any decision.
    pub(crate) fn seen(&mut self, device: &str, address: IpAddr, now: u64) {
        let Some(stored) = self.stored.devices.iter_mut().find(|stored| stored.device.id == device)
        else {
            return;
        };
        stored.device.last_seen_at = Some(now);
        stored.device.last_address = Some(address.to_string());
        if let Err(error) = self.save() {
            tracing::warn!(%error, "cannot save when a remote device was seen");
        }
    }

    pub(crate) fn retry(&mut self, generation: u64) {
        if generation == self.generation && self.stored.enabled && self.running.is_none() {
            self.start_or_retry();
        }
    }

    fn start_or_retry(&mut self) {
        let Err(error) = self.start() else { return };
        tracing::warn!(%error, "the remote gateway did not start; trying again later");
        let generation = self.generation;
        let commands = self.commands.clone();
        tokio::spawn(async move {
            tokio::time::sleep(RETRY_EVERY).await;
            let retry = move |core: &mut crate::core::Core| core.remote_retry(generation);
            let _ = commands.send(Command::Continue(Box::new(retry)));
        });
    }

    fn start(&mut self) -> Result<(), String> {
        self.stop();
        let result = self.listen();
        self.error = result.as_ref().err().cloned();
        let running = result?;
        tracing::info!(address = %running.address, "the remote gateway is listening");
        self.running = Some(running);
        Ok(())
    }

    fn listen(&self) -> Result<Running, String> {
        let wanted = match &self.stored.listen {
            Some(listen) => parse_listen(listen)?,
            None => SocketAddr::new(lan_address()?, DEFAULT_PORT),
        };
        let listener = std::net::TcpListener::bind(wanted)
            .and_then(|listener| {
                listener.set_nonblocking(true)?;
                tokio::net::TcpListener::from_std(listener)
            })
            .map_err(|error| format!("cannot listen on {wanted}: {error}"))?;
        let address = listener.local_addr().map_err(|error| error.to_string())?;
        let shown = if address.ip().is_unspecified() {
            SocketAddr::new(lan_address()?, address.port())
        } else {
            address
        };
        let (stop, stopped) = watch::channel(false);
        let gateway = gateway::Gateway {
            keys: self.keys.clone(),
            port: address.port(),
            hosts: self.stored.hosts.clone(),
            web_dir: self.web_dir.clone(),
            commands: self.commands.clone(),
            limiter: Mutex::new(auth::Limiter::new(Duration::from_secs(300), 10, 50)),
            stopped,
        };
        let task = tokio::spawn(gateway::serve(listener, Arc::new(gateway)));
        Ok(Running { address, url: format!("http://{shown}/"), task, stop })
    }

    fn stop(&mut self) {
        self.generation += 1;
        self.error = None;
        if self.running.take().is_some() {
            tracing::info!("the remote gateway stopped");
        }
    }

    fn save(&self) -> Result<(), RpcError> {
        crate::settings::save(&self.file, &self.stored).map_err(|error| {
            RpcError::new(
                codes::INTERNAL_ERROR,
                format!("cannot write {}: {error}", self.file.display()),
            )
        })
    }

    fn free_id(&self) -> String {
        loop {
            let mut bytes = [0u8; 3];
            getrandom::fill(&mut bytes).expect("the system has a source of randomness");
            let id: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            if !self.stored.devices.iter().any(|stored| stored.device.id == id) {
                return id;
            }
        }
    }

    fn free_name(&self) -> String {
        (1..)
            .map(|number| format!("Device {number}"))
            .find(|name| !self.stored.devices.iter().any(|stored| &stored.device.name == name))
            .expect("some number is free")
    }
}

fn invalid(message: impl Into<String>) -> RpcError {
    RpcError::new(codes::INVALID_PARAMS, message)
}

/// `ip:port`, or an IP alone for the default port.
fn parse_listen(listen: &str) -> Result<SocketAddr, String> {
    listen
        .parse::<SocketAddr>()
        .or_else(|_| listen.parse::<IpAddr>().map(|ip| SocketAddr::new(ip, DEFAULT_PORT)))
        .map_err(|_| format!("{listen:?} is not an address: give an IP and a port, like 192.168.1.10:{DEFAULT_PORT}"))
}

/// This computer's address in its local network: the one the system would send from
/// to the outside. Connecting a UDP socket sends nothing; it only picks the route.
fn lan_address() -> Result<IpAddr, String> {
    let route = || -> std::io::Result<IpAddr> {
        let socket = UdpSocket::bind("0.0.0.0:0")?;
        // TEST-NET-1: never answered, only routed.
        socket.connect("192.0.2.1:9")?;
        Ok(socket.local_addr()?.ip())
    };
    let address = route().map_err(|error| {
        format!("cannot find this computer's address in the local network ({error}); give one with --listen")
    })?;
    match address {
        IpAddr::V4(v4) if v4.is_private() || v4.is_link_local() => Ok(address),
        _ => Err(format!(
            "this computer's address {address} is not in a private network; give the address to listen on with --listen"
        )),
    }
}

/// The browser app installed beside the daemon: `<bin>/web` (`./dev app`, a copied
/// install) or `<prefix>/share/qcc/web` (a package).
fn find_web_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?;
    let candidates = [bin.join("web"), bin.join("../share/qcc/web")];
    candidates.into_iter().find(|dir| dir.join("index.html").is_file()).map(|dir| normalize(&dir))
}

fn normalize(dir: &Path) -> PathBuf {
    dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listen_takes_an_address_with_or_without_a_port() {
        assert_eq!(parse_listen("192.168.1.10:8000").unwrap().port(), 8000);
        assert_eq!(parse_listen("192.168.1.10").unwrap().port(), DEFAULT_PORT);
        assert_eq!(parse_listen("[::1]:9000").unwrap().port(), 9000);
        assert!(parse_listen("pc.lan:8000").is_err());
    }
}
