use std::collections::{HashMap, HashSet};
use std::time::Duration;

use qcc_domain::{ThreadId, ThreadState};
use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    BROWSER_CANCELLED, BROWSER_DONE, BROWSER_REQUEST, BROWSER_TIMEOUT_MAX_MS, BROWSER_TIMEOUT_MS,
    BrowserAnswerParams, BrowserCancelledNotification, BrowserCommand, BrowserDoneNotification,
    BrowserOutcome, BrowserPicture, BrowserReport, BrowserRequestNotification, BrowserRunParams,
    Empty, NewAttachment,
};
use tokio::sync::mpsc::UnboundedSender;

use super::{Command, Core, Responder, attachments, notify, thread_not_found};

/// The desktop apps that answer browser commands, and the commands they have not
/// answered yet.
#[derive(Default)]
pub(super) struct Browser {
    /// The last one is asked.
    hosts: Vec<Host>,
    pending: HashMap<u64, Pending>,
    last_request: u64,
    /// Threads whose agent used a page in the turn that is running.
    used: HashSet<ThreadId>,
}

struct Host {
    connection: u64,
    out: UnboundedSender<String>,
}

struct Pending {
    /// The connection asked.
    host: u64,
    /// The connection that waits for the outcome.
    caller: u64,
    thread: ThreadId,
    responder: Responder,
}

impl Browser {
    fn tell(&self, connection: u64, method: &str, params: impl serde::Serialize) {
        if let Some(host) = self.hosts.iter().find(|host| host.connection == connection) {
            notify(&host.out, method, params);
        }
    }

    /// Fails what the host still owed, and calls off what the caller waited for.
    fn disconnected(&mut self, connection: u64) {
        let (gone, kept): (HashMap<_, _>, HashMap<_, _>) = std::mem::take(&mut self.pending)
            .into_iter()
            .partition(|(_, pending)| pending.host == connection || pending.caller == connection);
        self.pending = kept;
        for (request, pending) in gone {
            if pending.host == connection {
                pending.responder.reply::<Empty>(Err(RpcError::new(
                    codes::BROWSER_UNAVAILABLE,
                    "the qcc app was closed before the command finished",
                )));
            } else {
                self.tell(
                    pending.host,
                    BROWSER_CANCELLED,
                    BrowserCancelledNotification { request },
                );
            }
        }
        self.hosts.retain(|host| host.connection != connection);
    }
}

impl Core {
    pub(super) fn browser_host(
        &mut self,
        connection: u64,
        out: Option<UnboundedSender<String>>,
    ) -> Result<Empty, RpcError> {
        if self.connection_devices.contains_key(&connection) {
            return Err(RpcError::new(
                codes::INVALID_PARAMS,
                "only the qcc app on this computer can hold the threads' pages",
            ));
        }
        let out = out.ok_or_else(|| {
            RpcError::new(codes::INVALID_PARAMS, "browser.host needs a connection to ask on")
        })?;
        self.browser.hosts.retain(|host| host.connection != connection);
        self.browser.hosts.push(Host { connection, out });
        Ok(Empty {})
    }

    pub(super) fn browser_run(&mut self, caller: u64, p: BrowserRunParams, responder: Responder) {
        let BrowserRunParams { thread_id, command, timeout_ms } = p;
        let refused = match self.thread_state(&thread_id) {
            None => Some(thread_not_found(&thread_id)),
            Some(ThreadState::Archived) => Some(RpcError::new(
                codes::THREAD_ARCHIVED,
                format!("thread {thread_id} is archived"),
            )),
            Some(_) => None,
        };
        if let Some(error) = refused {
            return responder.reply::<Empty>(Err(error));
        }
        let Some(host) = self.browser.hosts.last() else {
            return responder.reply::<Empty>(Err(RpcError::new(
                codes::BROWSER_UNAVAILABLE,
                "the qcc app is not open: a thread's page lives in it. Ask the user to open it.",
            )));
        };

        self.browser.last_request += 1;
        let request = self.browser.last_request;
        let in_turn = matches!(
            self.thread_state(&thread_id),
            Some(ThreadState::Working | ThreadState::Waiting)
        );
        if in_turn && !matches!(command, BrowserCommand::Status | BrowserCommand::Tabs) {
            self.browser.used.insert(thread_id.clone());
        }
        let timeout_ms = timeout_ms.unwrap_or(BROWSER_TIMEOUT_MS).min(BROWSER_TIMEOUT_MAX_MS);
        let notification = BrowserRequestNotification {
            request,
            thread_id: thread_id.clone(),
            command,
            timeout_ms,
            in_turn,
        };
        notify(&host.out, BROWSER_REQUEST, notification);
        let pending = Pending { host: host.connection, caller, thread: thread_id, responder };
        self.browser.pending.insert(request, pending);

        let commands = self.commands.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(timeout_ms)).await;
            let late = move |core: &mut Core| core.browser_timed_out(request, timeout_ms);
            let _ = commands.send(Command::Continue(Box::new(late)));
        });
    }

    fn browser_timed_out(&mut self, request: u64, timeout_ms: u64) {
        let Some(pending) = self.browser.pending.remove(&request) else { return };
        self.browser.tell(
            pending.host,
            BROWSER_CANCELLED,
            BrowserCancelledNotification { request },
        );
        pending.responder.reply::<Empty>(Err(RpcError::new(
            codes::BROWSER_FAILED,
            format!("the qcc app did not finish the command in {} s", timeout_ms.div_ceil(1000)),
        )));
    }

    pub(super) fn browser_answer(
        &mut self,
        connection: u64,
        p: BrowserAnswerParams,
    ) -> Result<Empty, RpcError> {
        let BrowserAnswerParams { request, outcome } = p;
        let asked = self.browser.pending.get(&request).is_some_and(|p| p.host == connection);
        if !asked {
            return Err(RpcError::new(
                codes::INVALID_PARAMS,
                format!("browser request {request} is not waiting for this connection"),
            ));
        }
        let Some(pending) = self.browser.pending.remove(&request) else {
            unreachable!("the request was just found");
        };
        let (mut report, picture) = match outcome {
            BrowserOutcome::Done { report, picture } => (*report, picture),
            BrowserOutcome::Failed { message } => {
                let error = RpcError::new(codes::BROWSER_FAILED, message);
                pending.responder.reply::<Empty>(Err(error));
                return Ok(Empty {});
            }
        };
        let Some(picture) = picture else {
            pending.responder.reply(Ok(report));
            return Ok(Empty {});
        };
        let root = self.config.attachments_dir();
        tokio::task::spawn_blocking(move || {
            let file = NewAttachment {
                data: Some(picture.data),
                name: Some("page.png".into()),
                mime: Some("image/png".into()),
                ..NewAttachment::default()
            };
            let result: Result<BrowserReport, _> = attachments::store(&root, &pending.thread, file)
                .map(|kept| {
                    let (width, height) = (picture.width, picture.height);
                    report.picture = Some(BrowserPicture { path: kept.path, width, height });
                    report
                });
            pending.responder.reply(result);
        });
        Ok(Empty {})
    }

    pub(super) fn browser_disconnected(&mut self, connection: u64) {
        self.browser.disconnected(connection);
    }

    /// Lets go of the pages of the turns that just ended.
    pub(super) fn browser_turns_ended(&mut self) {
        for (thread_id, _) in &self.turn_ends {
            if self.browser.used.remove(thread_id) {
                let done = BrowserDoneNotification { thread_id: thread_id.clone() };
                for host in &self.browser.hosts {
                    notify(&host.out, BROWSER_DONE, &done);
                }
            }
        }
    }
}
