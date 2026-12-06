//! `remote.*`: the network gateway, run by [`crate::remote`].

use std::net::IpAddr;

use qcc_protocol::Method;
use qcc_protocol::jsonrpc::RpcError;
use qcc_protocol::methods::{RemoteDisable, RemoteEnable, RemotePair, RemoteRevoke, RemoteStatus};
use serde_json::Value;

use super::{Core, Responder, now_ms, params};

impl Core {
    /// Answers a `remote.*` method, or hands the responder back for one it does not know.
    pub(super) fn remote_rpc(
        &mut self,
        method: &str,
        raw: Value,
        responder: Responder,
    ) -> Option<Responder> {
        match method {
            RemoteStatus::NAME => {
                let result = params::<RemoteStatus>(raw).map(|_| self.remote.status());
                responder.reply(result);
            }
            RemoteEnable::NAME => {
                let result = params::<RemoteEnable>(raw).and_then(|p| self.remote.enable(p));
                responder.reply(result);
            }
            RemoteDisable::NAME => {
                let result = params::<RemoteDisable>(raw).and_then(|_| self.remote.disable());
                responder.reply(result);
            }
            RemotePair::NAME => {
                let result: Result<_, RpcError> =
                    params::<RemotePair>(raw).and_then(|p| self.remote.pair(p, now_ms()));
                responder.reply(result);
            }
            RemoteRevoke::NAME => {
                let result = params::<RemoteRevoke>(raw).and_then(|p| self.remote.revoke(p));
                responder.reply(result);
            }
            _ => return Some(responder),
        }
        None
    }

    pub(crate) fn remote_seen(&mut self, device: &str, address: IpAddr, now: u64) {
        self.remote.seen(device, address, now);
    }

    pub(crate) fn remote_retry(&mut self, generation: u64) {
        self.remote.retry(generation);
    }
}
