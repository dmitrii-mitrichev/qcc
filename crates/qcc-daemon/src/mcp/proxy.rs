//! The proxy's HTTP side: `/mcp/<server>` forwards an agent's request to the
//! server as it is, with the server's headers and token in place of the proxy's
//! token, and streams the answer back; `/oauth/callback` is where the browser comes
//! back after signing in. A sign-in whose redirect URI is another loopback address
//! gets a [`CallbackListener`] of its own there.

use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{any, get};

use super::{CALLBACK_PATH, LOGIN_TIMEOUT, Mcp, TokenProblem};

/// An MCP message is JSON-RPC; one this large is not.
const MAX_REQUEST_BYTES: usize = 32 << 20;

/// Headers about one connection, not the message (RFC 9110 7.6.1), and those the
/// proxy sets itself.
const NOT_FORWARDED: &[HeaderName] = &[
    header::CONNECTION,
    header::HOST,
    header::AUTHORIZATION,
    header::CONTENT_LENGTH,
    header::TRANSFER_ENCODING,
    header::TE,
    header::TRAILER,
    header::UPGRADE,
    header::PROXY_AUTHORIZATION,
    header::PROXY_AUTHENTICATE,
];

pub(super) async fn serve(listener: tokio::net::TcpListener, mcp: Mcp) {
    let app = Router::new()
        .route("/mcp/{name}", any(forward))
        .route(CALLBACK_PATH, get(callback))
        .with_state(mcp);
    if let Err(error) = axum::serve(listener, app).await {
        tracing::error!(%error, "the MCP proxy stopped");
    }
}

fn plain(status: StatusCode, message: &str) -> Response {
    (status, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], format!("{message}\n"))
        .into_response()
}

/// Only names of this machine reach the proxy: a page of another site that
/// rebinds its own name to 127.0.0.1 is turned away.
fn local_host(headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|host| host.to_str().ok()) else {
        return true;
    };
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

fn hop_by_hop(headers: &HeaderMap) -> Vec<HeaderName> {
    // `Connection` may name more headers that are about the connection only.
    let mut names: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| HeaderName::try_from(name.trim()).ok())
        .collect();
    names.extend(NOT_FORWARDED.iter().cloned());
    names.push(HeaderName::from_static("keep-alive"));
    names
}

async fn forward(State(mcp): State<Mcp>, Path(name): Path<String>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if !local_host(&parts.headers) {
        return plain(
            StatusCode::MISDIRECTED_REQUEST,
            "the MCP proxy answers only to this machine",
        );
    }
    let token = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    if !token.is_some_and(|token| mcp.admits(token.trim())) {
        return plain(StatusCode::UNAUTHORIZED, "the qcc MCP proxy token is missing or wrong");
    }
    let Some(server) = mcp.server(&name) else {
        return plain(StatusCode::NOT_FOUND, &format!("there is no HTTP MCP server {name:?}"));
    };
    let body = match axum::body::to_bytes(body, MAX_REQUEST_BYTES).await {
        Ok(body) => body,
        Err(error) => return plain(StatusCode::PAYLOAD_TOO_LARGE, &error.to_string()),
    };
    let url = match parts.uri.query() {
        Some(query) if server.url.contains('?') => format!("{}&{query}", server.url),
        Some(query) => format!("{}?{query}", server.url),
        None => server.url.clone(),
    };
    let mut headers = parts.headers.clone();
    for name in hop_by_hop(&parts.headers) {
        headers.remove(name);
    }
    for (name, value) in &server.headers {
        if let (Ok(name), Ok(value)) =
            (HeaderName::try_from(name.as_str()), HeaderValue::try_from(value.as_str()))
        {
            headers.insert(name, value);
        }
    }

    let mut access = match mcp.access_token(&name, None).await {
        Ok(access) => access,
        Err(problem) => return token_problem(&name, problem),
    };
    // The request is sent again at most once: after a 401 that a refreshed token
    // may cure. The server refused it before reading it, so it is safe to repeat.
    loop {
        let mut headers = headers.clone();
        if let Some(access) = &access {
            match HeaderValue::try_from(format!("Bearer {access}")) {
                Ok(value) => headers.insert(header::AUTHORIZATION, value),
                Err(_) => return plain(StatusCode::BAD_GATEWAY, "the token is not a header value"),
            };
        }
        let sent = mcp
            .inner
            .upstream_http
            .request(parts.method.clone(), &url)
            .headers(headers)
            .body(body.clone())
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => {
                tracing::warn!(server = %name, %error, "an MCP server cannot be reached");
                return plain(StatusCode::BAD_GATEWAY, &format!("cannot reach {name}: {error}"));
            }
        };
        if response.status() == StatusCode::UNAUTHORIZED
            && let Some(refused) = &access
        {
            match mcp.access_token(&name, Some(refused)).await {
                Ok(Some(fresh)) if &fresh != refused => {
                    access = Some(fresh);
                    continue;
                }
                Ok(_) => {}
                Err(problem) => return token_problem(&name, problem),
            }
        }
        return relay(response);
    }
}

/// The server's answer as it comes, chunk by chunk: an SSE stream is never
/// gathered first.
fn relay(response: reqwest::Response) -> Response {
    let status = response.status();
    let mut headers = response.headers().clone();
    for name in hop_by_hop(response.headers()) {
        headers.remove(name);
    }
    // The server's own sign-in is the daemon's business; an agent that saw it would
    // try to sign in itself.
    headers.remove(header::WWW_AUTHENTICATE);
    let mut relayed = Response::new(Body::from_stream(response.bytes_stream()));
    *relayed.status_mut() = status;
    *relayed.headers_mut() = headers;
    relayed
}

fn token_problem(name: &str, problem: TokenProblem) -> Response {
    match problem {
        TokenProblem::SignedOut => plain(
            StatusCode::UNAUTHORIZED,
            &format!("qcc is not signed in to {name}: run `qcc mcp login {name}`"),
        ),
        TokenProblem::Unavailable(error) => plain(StatusCode::BAD_GATEWAY, &error),
    }
}

async fn callback(
    State(mcp): State<Mcp>,
    headers: HeaderMap,
    Query(query): Query<BTreeMap<String, String>>,
) -> Response {
    answer(&mcp, &headers, &query, None).await
}

/// A listener for one sign-in on the port of its redirect URI. It answers only on
/// the URI's path and only to that sign-in, and stops when dropped or when the
/// sign-in would have timed out anyway.
pub(super) struct CallbackListener {
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl CallbackListener {
    /// Listen on every one of `addrs` (`localhost` is both 127.0.0.1 and ::1, and
    /// the browser may pick either). A machine without IPv6 still gets the IPv4
    /// one; a port another program holds fails it.
    pub(super) async fn bind(
        addrs: &[IpAddr],
        port: u16,
        path: &str,
        mcp: &Mcp,
        login_id: &str,
    ) -> std::io::Result<Self> {
        let mut listeners = Vec::new();
        let mut unavailable = None;
        for addr in addrs {
            match tokio::net::TcpListener::bind(SocketAddr::new(*addr, port)).await {
                Ok(listener) => listeners.push(listener),
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => return Err(error),
                Err(error) => {
                    tracing::debug!(%addr, port, %error, "cannot listen for the browser there");
                    unavailable = Some(error);
                }
            }
        }
        if listeners.is_empty() {
            return Err(unavailable.unwrap_or_else(|| std::io::ErrorKind::AddrNotAvailable.into()));
        }
        let waiter =
            Waiter { mcp: mcp.clone(), login_id: login_id.to_owned(), path: path.to_owned() };
        let app = Router::new().fallback(get(wait_here)).with_state(waiter);
        let tasks = listeners
            .into_iter()
            .map(|listener| {
                let app = app.clone();
                tokio::spawn(async move {
                    let _ = tokio::time::timeout(LOGIN_TIMEOUT, axum::serve(listener, app)).await;
                })
            })
            .collect();
        Ok(Self { tasks })
    }

    /// Stop listening and wait until the port is let go: dropping only asks for it.
    pub(super) async fn close(mut self) {
        let tasks = std::mem::take(&mut self.tasks);
        for task in &tasks {
            task.abort();
        }
        for task in tasks {
            let _ = task.await;
        }
    }
}

impl Drop for CallbackListener {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

#[derive(Clone)]
struct Waiter {
    mcp: Mcp,
    login_id: String,
    path: String,
}

async fn wait_here(
    State(waiter): State<Waiter>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<BTreeMap<String, String>>,
) -> Response {
    if uri.path() != waiter.path {
        return page(StatusCode::NOT_FOUND, "Not found", "qcc waits for the browser elsewhere.");
    }
    answer(&waiter.mcp, &headers, &query, Some(&waiter.login_id)).await
}

async fn answer(
    mcp: &Mcp,
    headers: &HeaderMap,
    query: &BTreeMap<String, String>,
    only: Option<&str>,
) -> Response {
    if !local_host(headers) {
        return plain(
            StatusCode::MISDIRECTED_REQUEST,
            "the MCP proxy answers only to this machine",
        );
    }
    let Some(state) = query.get("state") else {
        return page(StatusCode::BAD_REQUEST, "Sign-in failed", "The answer has no state.");
    };
    let code = match (query.get("code"), query.get("error")) {
        (_, Some(error)) => {
            let description =
                query.get("error_description").map_or(String::new(), |d| format!(": {d}"));
            Err(format!("the authorization server said {error}{description}"))
        }
        (Some(code), None) => Ok(code.as_str()),
        (None, None) => Err("the answer has no code".to_owned()),
    };
    match mcp.callback(state, code, only).await {
        Ok(name) => page(
            StatusCode::OK,
            "Signed in",
            &format!("qcc is signed in to the MCP server {name}. You can close this tab."),
        ),
        Err(error) => page(StatusCode::BAD_REQUEST, "Sign-in failed", &error),
    }
}

fn page(status: StatusCode, title: &str, message: &str) -> Response {
    let escape = |text: &str| {
        text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    };
    let html = format!(
        "<!doctype html><meta charset=utf-8><title>qcc: {title}</title>\
         <body style=\"font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto\">\
         <h1>{title}</h1><p>{}</p></body>",
        escape(message)
    );
    (status, Html(html)).into_response()
}
