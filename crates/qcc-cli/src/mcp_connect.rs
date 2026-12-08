//! `qcc mcp connect`: an MCP server over stdio for an agent that takes only stdio
//! servers, made of an HTTP server reached through the daemon's proxy. Each line on
//! stdin is a JSON-RPC message POSTed as streamable HTTP; what the server answers,
//! as JSON or as an SSE stream, comes out on stdout a message per line, and so do the
//! messages it sends on its own on the GET stream.

use std::collections::BTreeMap;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{Context, bail};
use http_body_util::{BodyExt as _, Empty, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::{ACCEPT, CONTENT_TYPE, HOST};
use hyper::{Method, Request, Response, StatusCode, Uri};
use hyper_util::rt::TokioIo;
use qcc_client::Client;
use qcc_client::protocol::methods::{McpEndpoint, McpEndpointParams};
use qcc_client::protocol::paths;
use qcc_domain::ThreadId;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::sync::{mpsc, watch};

const SESSION_HEADER: &str = "mcp-session-id";
const VERSION_HEADER: &str = "mcp-protocol-version";
/// How long to wait before opening the server's GET stream again after it closed.
const RECONNECT_AFTER: Duration = Duration::from_secs(2);

/// What every request carries: where it goes, how it gets in, and what the server
/// said so far about the session.
#[derive(Clone)]
struct Peer {
    uri: Uri,
    headers: BTreeMap<String, String>,
    /// The session id and the protocol version, once the server named them.
    session: watch::Sender<(Option<String>, Option<String>)>,
}

pub(crate) async fn run(client: &Client, name: String) -> anyhow::Result<ExitCode> {
    let thread_id = std::env::var(paths::THREAD_ID_ENV).ok().filter(|id| !id.is_empty());
    let endpoint = client
        .call::<McpEndpoint>(McpEndpointParams { name, thread_id: thread_id.map(ThreadId::new) })
        .await?;
    let uri: Uri = endpoint.url.parse().context("the proxy's address is not a URL")?;
    if uri.scheme_str() != Some("http") {
        bail!("the proxy's address {uri} is not plain HTTP on this machine");
    }
    let (session, _) = watch::channel((None, None));
    let peer = Peer { uri, headers: endpoint.headers, session };

    let (out, mut lines) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = lines.recv().await {
            if stdout.write_all(line.as_bytes()).await.is_err()
                || stdout.write_all(b"\n").await.is_err()
                || stdout.flush().await.is_err()
            {
                break;
            }
        }
    });

    let listening = tokio::spawn(listen(peer.clone(), out.clone()));
    let mut stdin = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = stdin.next_line().await.context("cannot read stdin")? {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            eprintln!("qcc mcp connect: dropped a line that is not JSON");
            continue;
        };
        let (peer, out) = (peer.clone(), out.clone());
        // A long tool call must not hold up the messages after it.
        tokio::spawn(async move {
            if let Err(error) = post(&peer, &line, &out).await {
                eprintln!("qcc mcp connect: {error}");
                if let Some(id) = message.get("id").filter(|_| message.get("method").is_some()) {
                    let failed = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {"code": -32000, "message": error.to_string()},
                    });
                    let _ = out.send(failed.to_string());
                }
            }
        });
    }
    listening.abort();
    end_session(&peer).await;
    drop(out);
    let _ = tokio::time::timeout(Duration::from_secs(5), writer).await;
    Ok(ExitCode::SUCCESS)
}

async fn send(
    peer: &Peer,
    method: Method,
    accept: &str,
    body: Option<String>,
    last_event: Option<&str>,
) -> anyhow::Result<Response<Incoming>> {
    let authority = peer.uri.authority().context("the proxy's address has no host")?.clone();
    let stream = tokio::net::TcpStream::connect(authority.as_str())
        .await
        .with_context(|| format!("cannot reach the daemon's MCP proxy at {authority}"))?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(connection);
    let path = peer.uri.path_and_query().map_or("/", |path| path.as_str());
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(HOST, authority.as_str())
        .header(ACCEPT, accept);
    for (name, value) in &peer.headers {
        request = request.header(name, value);
    }
    let (session, version) = peer.session.borrow().clone();
    if let Some(session) = session {
        request = request.header(SESSION_HEADER, session);
    }
    if let Some(version) = version {
        request = request.header(VERSION_HEADER, version);
    }
    if let Some(last_event) = last_event {
        request = request.header("last-event-id", last_event);
    }
    let request = match body {
        Some(body) => request
            .header(CONTENT_TYPE, "application/json")
            .body(Full::new(Bytes::from(body)).boxed())?,
        None => request.body(Empty::new().boxed())?,
    };
    Ok(sender.send_request(request).await?)
}

/// POST one message and pass on what comes back.
async fn post(
    peer: &Peer,
    message: &str,
    out: &mpsc::UnboundedSender<String>,
) -> anyhow::Result<()> {
    let accept = "application/json, text/event-stream";
    let response = send(peer, Method::POST, accept, Some(message.to_owned()), None).await?;
    if let Some(session) = header(&response, SESSION_HEADER) {
        peer.session.send_modify(|(known, _)| *known = Some(session));
    }
    let status = response.status();
    if status == StatusCode::ACCEPTED {
        return Ok(());
    }
    if !status.is_success() {
        let body = response.into_body().collect().await.map(|b| b.to_bytes()).unwrap_or_default();
        bail!("the server answered {status}: {}", String::from_utf8_lossy(&body).trim());
    }
    if is_event_stream(&response) {
        relay_events(peer, response, out, &mut None).await
    } else {
        let body = response.into_body().collect().await?.to_bytes();
        let text = String::from_utf8_lossy(&body);
        if !text.trim().is_empty() {
            emit(peer, text.trim(), out);
        }
        Ok(())
    }
}

/// The server's own stream: messages it sends outside answers. Opened once the
/// session has an id, and again after it ends, from the last event seen.
async fn listen(peer: Peer, out: mpsc::UnboundedSender<String>) {
    let mut session = peer.session.subscribe();
    if session.wait_for(|(id, _)| id.is_some()).await.is_err() {
        return;
    }
    let mut last_event: Option<String> = None;
    loop {
        let response = match send(
            &peer,
            Method::GET,
            "text/event-stream",
            None,
            last_event.as_deref(),
        )
        .await
        {
            Ok(response) => response,
            Err(error) => {
                eprintln!("qcc mcp connect: the server's stream: {error}");
                return;
            }
        };
        // 405: the server sends nothing on its own.
        if !response.status().is_success() || !is_event_stream(&response) {
            return;
        }
        if let Err(error) = relay_events(&peer, response, &out, &mut last_event).await {
            eprintln!("qcc mcp connect: the server's stream: {error}");
        }
        tokio::time::sleep(RECONNECT_AFTER).await;
    }
}

/// Every `data` of an SSE stream as a message, as the stream comes.
async fn relay_events(
    peer: &Peer,
    response: Response<Incoming>,
    out: &mpsc::UnboundedSender<String>,
    last_event: &mut Option<String>,
) -> anyhow::Result<()> {
    let mut body = response.into_body();
    let mut events = EventParser::default();
    while let Some(frame) = body.frame().await {
        let Ok(chunk) = frame?.into_data() else { continue };
        for event in events.push(&chunk) {
            if let Some(id) = event.id {
                *last_event = Some(id);
            }
            if !event.data.trim().is_empty() {
                emit(peer, &event.data, out);
            }
        }
    }
    Ok(())
}

/// Write a message out, learning the protocol version from the answer to
/// `initialize`: later requests must carry it.
fn emit(peer: &Peer, message: &str, out: &mpsc::UnboundedSender<String>) {
    if let Ok(value) = serde_json::from_str::<Value>(message)
        && let Some(version) = value["result"]["protocolVersion"].as_str()
    {
        let version = version.to_owned();
        peer.session.send_modify(|(_, known)| *known = Some(version));
    }
    // One message per line: a pretty-printed answer would break the framing.
    let line = match serde_json::from_str::<Value>(message) {
        Ok(value) => value.to_string(),
        Err(_) => message.replace('\n', " "),
    };
    let _ = out.send(line);
}

async fn end_session(peer: &Peer) {
    if peer.session.borrow().0.is_none() {
        return;
    }
    let ended = send(peer, Method::DELETE, "application/json", None, None);
    let _ = tokio::time::timeout(Duration::from_secs(2), ended).await;
}

fn header(response: &Response<Incoming>, name: &str) -> Option<String> {
    response.headers().get(name)?.to_str().ok().map(str::to_owned)
}

fn is_event_stream(response: &Response<Incoming>) -> bool {
    header(response, CONTENT_TYPE.as_str())
        .is_some_and(|kind| kind.starts_with("text/event-stream"))
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Event {
    id: Option<String>,
    data: String,
}

/// The SSE format: fields a line each, an empty line ends an event.
#[derive(Default)]
struct EventParser {
    pending: Vec<u8>,
    id: Option<String>,
    data: Vec<String>,
}

impl EventParser {
    fn push(&mut self, chunk: &[u8]) -> Vec<Event> {
        self.pending.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(end) = self.pending.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                if !self.data.is_empty() || self.id.is_some() {
                    events.push(Event { id: self.id.take(), data: self.data.join("\n") });
                    self.data.clear();
                }
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "data" => self.data.push(value.to_owned()),
                "id" => self.id = Some(value.to_owned()),
                _ => {}
            }
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_found_across_chunks() {
        let mut parser = EventParser::default();
        assert!(parser.push(b"id: 7\r\ndata: {\"a\":").is_empty());
        let events = parser.push(b"1}\r\n\r\n: keep-alive\n\ndata: x\ndata: y\n\n");
        assert_eq!(
            events,
            [
                Event { id: Some("7".into()), data: "{\"a\":1}".into() },
                Event { id: None, data: "x\ny".into() },
            ]
        );
    }
}
