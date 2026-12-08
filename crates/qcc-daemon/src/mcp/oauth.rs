//! Signing in to an MCP server with OAuth, the way the MCP authorization spec
//! (2025-06-18 and later) has a client do it: discovery from the server's 401
//! through Protected Resource Metadata (RFC 9728) to the authorization server's
//! metadata (RFC 8414, OpenID Connect discovery), Dynamic Client Registration
//! (RFC 7591), the authorization code grant with PKCE (S256) and resource
//! indicators (RFC 8707), and refreshing tokens.
//!
//! Nothing here keeps state: the caller stores what these functions return.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use qcc_protocol::methods::McpTokenAuthMethod;
use reqwest::StatusCode;
use reqwest::header::{ACCEPT, CONTENT_TYPE, WWW_AUTHENTICATE};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use url::Url;

/// The protocol version qcc's probe speaks: a server that wants a token answers
/// 401 before it looks at the version anyway.
const PROBE_PROTOCOL_VERSION: &str = "2025-06-18";
/// A server that has not answered by then is not one to sign in to now.
const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
/// Discovery documents are small; a server that sends more is not sending one.
const MAX_DOCUMENT_BYTES: usize = 1 << 20;

/// Random bytes as URL-safe text: PKCE verifiers, `state`, proxy keys.
pub(crate) fn random_text(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer).expect("the system has a source of randomness");
    URL_SAFE_NO_PAD.encode(buffer)
}

/// A PKCE pair (RFC 7636): the verifier stays with the daemon, the challenge goes
/// in the authorization URL.
pub(crate) struct Pkce {
    pub(crate) verifier: String,
    pub(crate) challenge: String,
}

impl Pkce {
    pub(crate) fn new() -> Self {
        // 32 bytes make a 43-character verifier, the shortest RFC 7636 allows.
        let verifier = random_text(32);
        let challenge = challenge_of(&verifier);
        Self { verifier, challenge }
    }
}

fn challenge_of(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// What a server's 401 says about signing in: its `WWW-Authenticate: Bearer` parameters.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Challenge {
    pub(crate) resource_metadata: Option<String>,
    pub(crate) scope: Option<String>,
}

/// The parameters of the `Bearer` challenge in a `WWW-Authenticate` value. Other
/// schemes in the same value are skipped.
pub(crate) fn parse_challenge(value: &str) -> Challenge {
    let mut challenge = Challenge::default();
    let mut in_bearer = false;
    let mut rest = value.trim();
    while !rest.is_empty() {
        rest = rest.trim_start_matches([',', ' ', '\t']);
        let end = rest.find([' ', '=', ',']).unwrap_or(rest.len());
        let (word, after) = rest.split_at(end);
        let after_spaces = after.trim_start();
        if let Some(value_start) = after_spaces.strip_prefix('=') {
            let (value, remaining) = param_value(value_start.trim_start());
            if in_bearer {
                match word.to_ascii_lowercase().as_str() {
                    "resource_metadata" => challenge.resource_metadata = Some(value),
                    "scope" => challenge.scope = Some(value),
                    _ => {}
                }
            }
            rest = remaining;
        } else {
            // A word not followed by `=` starts a new challenge.
            in_bearer = word.eq_ignore_ascii_case("bearer");
            rest = after;
        }
    }
    challenge
}

/// A parameter's value, quoted or a bare token, and what follows it.
fn param_value(text: &str) -> (String, &str) {
    let Some(quoted) = text.strip_prefix('"') else {
        let end = text.find([',', ' ']).unwrap_or(text.len());
        return (text[..end].to_owned(), &text[end..]);
    };
    let mut value = String::new();
    let mut chars = quoted.char_indices();
    while let Some((index, char)) = chars.next() {
        match char {
            '\\' => {
                if let Some((_, escaped)) = chars.next() {
                    value.push(escaped);
                }
            }
            '"' => return (value, &quoted[index + 1..]),
            char => value.push(char),
        }
    }
    (value, "")
}

/// The authorization server's metadata that signing in needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct AuthServer {
    #[serde(default)]
    pub(crate) issuer: Option<String>,
    pub(crate) authorization_endpoint: String,
    pub(crate) token_endpoint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) registration_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) token_endpoint_auth_methods_supported: Vec<String>,
    #[serde(default, skip_serializing)]
    pub(crate) code_challenge_methods_supported: Vec<String>,
}

/// Where and how to sign in to one MCP server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Discovery {
    pub(crate) server: AuthServer,
    /// The `resource` to ask tokens for (RFC 8707).
    pub(crate) resource: String,
    /// The scopes the server asked for, if it named any.
    pub(crate) scope: Option<String>,
}

#[derive(Deserialize)]
struct ResourceMetadata {
    #[serde(default)]
    resource: Option<String>,
    #[serde(default)]
    authorization_servers: Vec<String>,
    #[serde(default)]
    scopes_supported: Vec<String>,
}

/// Ask the MCP server to start a session without a token. `Some` with what its 401
/// says if it wants one, `None` if it let the request in or refused it otherwise.
pub(crate) async fn probe(
    http: &reqwest::Client,
    url: &str,
    headers: &BTreeMap<String, String>,
) -> Result<Option<Challenge>, String> {
    let initialize = json!({
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": PROBE_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": "qcc", "version": env!("CARGO_PKG_VERSION")},
        },
    });
    let mut request = http
        .post(url)
        .timeout(PROBE_TIMEOUT)
        .header(ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", PROBE_PROTOCOL_VERSION)
        .json(&initialize);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.map_err(|error| describe(url, &error))?;
    if response.status() != StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    let challenge = response
        .headers()
        .get_all(WWW_AUTHENTICATE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .map(parse_challenge)
        .find(|challenge| *challenge != Challenge::default())
        .unwrap_or_default();
    Ok(Some(challenge))
}

/// Find the authorization server of the MCP server at `url` and what to ask it for.
pub(crate) async fn discover(
    http: &reqwest::Client,
    url: &str,
    headers: &BTreeMap<String, String>,
) -> Result<Discovery, String> {
    let server_url = Url::parse(url).map_err(|error| format!("{url:?} is not a URL: {error}"))?;
    let probed = probe(http, url, headers).await?;
    let asked_for_token = probed.is_some();
    let challenge = probed.unwrap_or_default();
    let mut metadata_urls: Vec<String> = challenge.resource_metadata.iter().cloned().collect();
    metadata_urls.extend(well_known(&server_url, "oauth-protected-resource", Placement::Inserted));
    metadata_urls.extend(well_known(&server_url, "oauth-protected-resource", Placement::Root));
    metadata_urls.dedup();
    let mut resource_metadata = None;
    for candidate in &metadata_urls {
        if let Some(found) = fetch_json::<ResourceMetadata>(http, candidate).await?
            && !found.authorization_servers.is_empty()
        {
            resource_metadata = Some(found);
            break;
        }
    }

    let resource = match resource_metadata.as_ref().and_then(|found| found.resource.clone()) {
        Some(resource) => {
            check_resource(&server_url, &resource)?;
            resource
        }
        None => canonical(&server_url),
    };
    let scope = challenge.scope.clone().or_else(|| {
        resource_metadata
            .as_ref()
            .map(|found| found.scopes_supported.join(" "))
            .filter(|scopes| !scopes.is_empty())
    });

    let server = match &resource_metadata {
        Some(found) => {
            let issuer = &found.authorization_servers[0];
            let issuer_url = Url::parse(issuer)
                .map_err(|error| format!("the authorization server {issuer:?}: {error}"))?;
            auth_server_metadata(http, &issuer_url)
                .await?
                .ok_or_else(|| format!("the authorization server {issuer} publishes no metadata"))?
        }
        // Servers of the 2025-03-26 spec have no resource metadata: the server's
        // origin is its authorization server, at default paths if it says nothing.
        None => {
            let origin = origin(&server_url);
            match auth_server_metadata(http, &origin).await? {
                Some(server) => server,
                // Default paths only for a server that did ask for a token: guessed
                // for any other, they would only fail later and less clearly.
                None if !asked_for_token => {
                    return Err(format!(
                        "{url} did not ask for a token (no 401) and publishes no OAuth metadata"
                    ));
                }
                None => AuthServer {
                    issuer: None,
                    authorization_endpoint: join(&origin, "/authorize"),
                    token_endpoint: join(&origin, "/token"),
                    registration_endpoint: Some(join(&origin, "/register")),
                    token_endpoint_auth_methods_supported: Vec::new(),
                    code_challenge_methods_supported: Vec::new(),
                },
            }
        }
    };
    if !server.code_challenge_methods_supported.is_empty()
        && !server.code_challenge_methods_supported.iter().any(|method| method == "S256")
    {
        return Err("the authorization server does not support PKCE with S256".into());
    }
    Ok(Discovery { server, resource, scope })
}

/// Where RFC 8414 and OpenID Connect put an issuer's metadata, in the order the MCP
/// spec has clients try them.
async fn auth_server_metadata(
    http: &reqwest::Client,
    issuer: &Url,
) -> Result<Option<AuthServer>, String> {
    let mut candidates = Vec::new();
    if issuer.path().trim_end_matches('/').is_empty() {
        candidates.extend(well_known(issuer, "oauth-authorization-server", Placement::Root));
        candidates.extend(well_known(issuer, "openid-configuration", Placement::Root));
    } else {
        candidates.extend(well_known(issuer, "oauth-authorization-server", Placement::Inserted));
        candidates.extend(well_known(issuer, "openid-configuration", Placement::Inserted));
        candidates.extend(well_known(issuer, "openid-configuration", Placement::Appended));
    }
    for candidate in candidates {
        if let Some(server) = fetch_json::<AuthServer>(http, &candidate).await? {
            return Ok(Some(server));
        }
    }
    Ok(None)
}

enum Placement {
    /// `/.well-known/<name>` at the origin.
    Root,
    /// `/.well-known/<name><path>`.
    Inserted,
    /// `<path>/.well-known/<name>`.
    Appended,
}

fn well_known(url: &Url, name: &str, placement: Placement) -> Option<String> {
    let path = url.path().trim_end_matches('/');
    let path = match placement {
        Placement::Root => format!("/.well-known/{name}"),
        Placement::Inserted if path.is_empty() => return None,
        Placement::Inserted => format!("/.well-known/{name}{path}"),
        Placement::Appended => format!("{path}/.well-known/{name}"),
    };
    Some(join(&origin(url), &path))
}

fn origin(url: &Url) -> Url {
    let mut origin = url.clone();
    origin.set_path("/");
    origin.set_query(None);
    origin.set_fragment(None);
    origin
}

fn join(base: &Url, path: &str) -> String {
    let mut url = base.clone();
    url.set_path(path);
    url.to_string()
}

/// The server's URL as a resource identifier: no fragment, no trailing slash.
fn canonical(url: &Url) -> String {
    let mut url = url.clone();
    url.set_fragment(None);
    url.to_string().trim_end_matches('/').to_owned()
}

/// A resource the metadata names must be the server itself, not some other
/// server's: tokens for it are what the proxy sends there.
fn check_resource(server: &Url, resource: &str) -> Result<(), String> {
    let named = Url::parse(resource)
        .map_err(|error| format!("the resource metadata names {resource:?}: {error}"))?;
    if named.origin() != server.origin() {
        return Err(format!("the resource metadata is for {resource}, not for {server}"));
    }
    Ok(())
}

/// A JSON document, or `None` when there is none at `url` (any status but 200).
async fn fetch_json<T: for<'de> Deserialize<'de>>(
    http: &reqwest::Client,
    url: &str,
) -> Result<Option<T>, String> {
    let response = http
        .get(url)
        .header(ACCEPT, "application/json")
        .header("MCP-Protocol-Version", PROBE_PROTOCOL_VERSION)
        .send()
        .await
        .map_err(|error| describe(url, &error))?;
    if response.status() != StatusCode::OK {
        return Ok(None);
    }
    let bytes = response.bytes().await.map_err(|error| describe(url, &error))?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Ok(None);
    }
    Ok(serde_json::from_slice(&bytes).ok())
}

fn describe(url: &str, error: &reqwest::Error) -> String {
    let mut message = format!("cannot reach {url}: {error}");
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        message = format!("{message}: {cause}");
        source = cause.source();
    }
    message
}

/// The client qcc signs in as.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Client {
    pub(crate) id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) secret: Option<String>,
    /// How the token endpoint wants the secret: as registration said, or the way
    /// the server last took it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) auth_method: Option<String>,
    /// The redirect the client was registered with, for a client qcc registered
    /// itself: a client registered for another one is registered again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) registered_for: Option<String>,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Client")
            .field("id", &self.id)
            .field("auth_method", &self.auth_method)
            .field("registered_for", &self.registered_for)
            .finish_non_exhaustive()
    }
}

/// Register qcc with the authorization server (RFC 7591).
pub(crate) async fn register(
    http: &reqwest::Client,
    server: &AuthServer,
    redirect_uri: &str,
    scope: Option<&str>,
) -> Result<Client, String> {
    let Some(endpoint) = &server.registration_endpoint else {
        return Err("the authorization server does not register clients by itself; \
             register one there and give its client id (`qcc mcp add … --client-id`)"
            .into());
    };
    let mut body = json!({
        "client_name": "qcc",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    if let Some(scope) = scope {
        body["scope"] = Value::from(scope);
    }
    let response = http
        .post(endpoint)
        .header(ACCEPT, "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|error| describe(endpoint, &error))?;
    let status = response.status();
    let text = response.text().await.map_err(|error| describe(endpoint, &error))?;
    if !status.is_success() {
        return Err(format!("registering a client failed ({status}): {}", oauth_error(&text)));
    }
    #[derive(Deserialize)]
    struct Registered {
        client_id: String,
        #[serde(default)]
        client_secret: Option<String>,
        #[serde(default)]
        token_endpoint_auth_method: Option<String>,
    }
    let registered: Registered = serde_json::from_str(&text)
        .map_err(|error| format!("the registration answer is not valid: {error}"))?;
    Ok(Client {
        id: registered.client_id,
        secret: registered.client_secret,
        auth_method: registered.token_endpoint_auth_method,
        registered_for: Some(redirect_uri.to_owned()),
    })
}

/// What the user opens to sign in.
pub(crate) struct AuthorizationRequest<'a> {
    pub(crate) server: &'a AuthServer,
    pub(crate) client_id: &'a str,
    pub(crate) redirect_uri: &'a str,
    pub(crate) challenge: &'a str,
    pub(crate) state: &'a str,
    pub(crate) scope: Option<&'a str>,
    pub(crate) resource: &'a str,
}

impl AuthorizationRequest<'_> {
    pub(crate) fn url(&self) -> Result<String, String> {
        let mut url = Url::parse(&self.server.authorization_endpoint).map_err(|error| {
            format!("the authorization endpoint {:?}: {error}", self.server.authorization_endpoint)
        })?;
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("response_type", "code")
                .append_pair("client_id", self.client_id)
                .append_pair("redirect_uri", self.redirect_uri)
                .append_pair("code_challenge", self.challenge)
                .append_pair("code_challenge_method", "S256")
                .append_pair("state", self.state)
                .append_pair("resource", self.resource);
            if let Some(scope) = self.scope {
                query.append_pair("scope", scope);
            }
        }
        Ok(url.into())
    }
}

/// The tokens of one server.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Tokens {
    pub(crate) access: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) refresh: Option<String>,
    /// Ms since the epoch. Absent: the server did not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) expires_at: Option<u64>,
}

impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tokens")
            .field("refresh", &self.refresh.is_some())
            .field("expires_at", &self.expires_at)
            .finish_non_exhaustive()
    }
}

/// Why the token endpoint gave no tokens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TokenError {
    /// The server refused the grant (an expired or revoked refresh token, a wrong
    /// code): only signing in again helps.
    Rejected(String),
    /// The server could not be reached or failed: trying later may work.
    Unavailable(String),
}

impl std::fmt::Display for TokenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Rejected(message) | Self::Unavailable(message) => f.write_str(message),
        }
    }
}

/// Trade the code the browser brought back for tokens. Without a `fixed` method,
/// the one the server took is remembered in `client`.
pub(crate) async fn exchange(
    http: &reqwest::Client,
    server: &AuthServer,
    client: &mut Client,
    fixed: Option<McpTokenAuthMethod>,
    grant: CodeGrant<'_>,
    now_ms: u64,
) -> Result<Tokens, TokenError> {
    let form = vec![
        ("grant_type", "authorization_code".to_owned()),
        ("code", grant.code.to_owned()),
        ("redirect_uri", grant.redirect_uri.to_owned()),
        ("code_verifier", grant.verifier.to_owned()),
        ("resource", grant.resource.to_owned()),
    ];
    token_request(http, server, client, fixed, &form, None, now_ms).await
}

pub(crate) struct CodeGrant<'a> {
    pub(crate) code: &'a str,
    pub(crate) verifier: &'a str,
    pub(crate) redirect_uri: &'a str,
    pub(crate) resource: &'a str,
}

/// New tokens for a refresh token. A server that sends no new refresh token lets
/// the old one be used again. Without a `fixed` method, the one the server took is
/// remembered in `client`.
pub(crate) async fn refresh(
    http: &reqwest::Client,
    server: &AuthServer,
    client: &mut Client,
    fixed: Option<McpTokenAuthMethod>,
    refresh_token: &str,
    resource: &str,
    now_ms: u64,
) -> Result<Tokens, TokenError> {
    let form = vec![
        ("grant_type", "refresh_token".to_owned()),
        ("refresh_token", refresh_token.to_owned()),
        ("resource", resource.to_owned()),
    ];
    token_request(http, server, client, fixed, &form, Some(refresh_token), now_ms).await
}

/// One try at the token endpoint.
enum Attempt {
    Tokens(Tokens),
    /// The server did not accept the client's credentials (`invalid_client`).
    ClientRefused(String),
    Failed(TokenError),
}

/// Ask the token endpoint, and when qcc chose how the client authenticates and the
/// server refused the client, ask once more the other secret way. Asking again is
/// safe: the server authenticates the client before it looks at the grant (RFC 6749,
/// 4.1.3 and 6), so a refused attempt spends neither the code nor the refresh token.
async fn token_request(
    http: &reqwest::Client,
    server: &AuthServer,
    client: &mut Client,
    fixed: Option<McpTokenAuthMethod>,
    form: &[(&'static str, String)],
    old_refresh: Option<&str>,
    now_ms: u64,
) -> Result<Tokens, TokenError> {
    let (first, fallback) = match fixed {
        Some(method) => (method, None),
        None => auth_attempts(server, client),
    };
    let mut tried = vec![first];
    let mut attempt = token_attempt(http, server, client, first, form, old_refresh, now_ms).await;
    if let (Attempt::ClientRefused(_), Some(second)) = (&attempt, fallback) {
        tried.push(second);
        attempt = token_attempt(http, server, client, second, form, old_refresh, now_ms).await;
    }
    match attempt {
        Attempt::Tokens(tokens) => {
            if fixed.is_none() {
                client.auth_method = Some(tried[tried.len() - 1].as_str().to_owned());
            }
            Ok(tokens)
        }
        Attempt::ClientRefused(message) => {
            let tried: Vec<&str> = tried.iter().map(|method| method.as_str()).collect();
            Err(TokenError::Rejected(format!(
                "{message} (tried {}); if the client authenticates another way, set it with \
                 `qcc mcp add … --token-auth-method client_secret_basic|client_secret_post|none`",
                tried.join(" and ")
            )))
        }
        Attempt::Failed(error) => Err(error),
    }
}

/// How qcc authenticates the client when the settings do not say: the method to try
/// first and the one to try if the server refuses the client.
fn auth_attempts(
    server: &AuthServer,
    client: &Client,
) -> (McpTokenAuthMethod, Option<McpTokenAuthMethod>) {
    use McpTokenAuthMethod::{ClientSecretBasic, ClientSecretPost};
    if client.secret.is_none() {
        return (McpTokenAuthMethod::None, None);
    }
    // What registration named or what the server took last time.
    let known = client.auth_method.as_deref().and_then(|name| name.parse().ok());
    let first = known.unwrap_or_else(|| {
        // RFC 8414: without a list, the token endpoint takes `client_secret_basic`.
        let methods = &server.token_endpoint_auth_methods_supported;
        let supported = |method: McpTokenAuthMethod| methods.iter().any(|m| m == method.as_str());
        if methods.is_empty() || supported(ClientSecretBasic) || !supported(ClientSecretPost) {
            ClientSecretBasic
        } else {
            ClientSecretPost
        }
    });
    let other = match first {
        ClientSecretBasic => Some(ClientSecretPost),
        ClientSecretPost => Some(ClientSecretBasic),
        McpTokenAuthMethod::None => None,
    };
    (first, other)
}

async fn token_attempt(
    http: &reqwest::Client,
    server: &AuthServer,
    client: &Client,
    method: McpTokenAuthMethod,
    form: &[(&'static str, String)],
    old_refresh: Option<&str>,
    now_ms: u64,
) -> Attempt {
    let endpoint = &server.token_endpoint;
    let mut form = form.to_vec();
    let mut request = http.post(endpoint).header(ACCEPT, "application/json");
    match (&client.secret, method) {
        (Some(secret), McpTokenAuthMethod::ClientSecretBasic) => {
            // RFC 6749 2.3.1: both are form-encoded before they are joined.
            let encode = |text: &str| -> String {
                url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
            };
            let credentials = format!("{}:{}", encode(&client.id), encode(secret));
            request =
                request.header("Authorization", format!("Basic {}", STANDARD.encode(credentials)));
        }
        (Some(secret), McpTokenAuthMethod::ClientSecretPost) => {
            form.push(("client_id", client.id.clone()));
            form.push(("client_secret", secret.clone()));
        }
        // A secret method without a secret has nothing more to send than `none`.
        (_, _) => form.push(("client_id", client.id.clone())),
    }
    let response = match request.form(&form).send().await {
        Ok(response) => response,
        Err(error) => return Attempt::Failed(TokenError::Unavailable(describe(endpoint, &error))),
    };
    let status = response.status();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let text = match response.text().await {
        Ok(text) => text,
        Err(error) => return Attempt::Failed(TokenError::Unavailable(describe(endpoint, &error))),
    };
    if status.is_client_error() {
        let message =
            format!("the authorization server refused ({status}): {}", oauth_error(&text));
        let client_refused = matches!(status, StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED)
            && oauth_error_code(&text).as_deref() == Some("invalid_client");
        return if client_refused {
            Attempt::ClientRefused(message)
        } else {
            Attempt::Failed(TokenError::Rejected(message))
        };
    }
    if !status.is_success() {
        return Attempt::Failed(TokenError::Unavailable(format!(
            "the authorization server failed ({status}): {}",
            oauth_error(&text)
        )));
    }
    match parse_tokens(&text, &content_type, old_refresh, now_ms) {
        Ok(tokens) => Attempt::Tokens(tokens),
        Err(error) => Attempt::Failed(error),
    }
}

fn parse_tokens(
    text: &str,
    content_type: &str,
    old_refresh: Option<&str>,
    now_ms: u64,
) -> Result<Tokens, TokenError> {
    #[derive(Deserialize)]
    struct Answer {
        access_token: String,
        #[serde(default)]
        refresh_token: Option<String>,
        #[serde(default)]
        expires_in: Option<u64>,
    }
    // A few servers still answer the form-encoded way GitHub's OAuth apps once did.
    let answer: Answer = if content_type.starts_with("application/x-www-form-urlencoded") {
        let pairs: BTreeMap<String, String> =
            url::form_urlencoded::parse(text.as_bytes()).into_owned().collect();
        serde_json::from_value(serde_json::to_value(pairs).expect("strings serialize"))
            .map_err(|error| TokenError::Rejected(format!("no tokens in the answer: {error}")))?
    } else {
        serde_json::from_str(text).map_err(|error| {
            TokenError::Rejected(format!("no tokens in the answer: {error}: {}", oauth_error(text)))
        })?
    };
    Ok(Tokens {
        access: answer.access_token,
        refresh: answer.refresh_token.or_else(|| old_refresh.map(str::to_owned)),
        expires_at: answer.expires_in.map(|seconds| now_ms + seconds * 1000),
    })
}

#[derive(Deserialize)]
struct OAuthError {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

/// The `error` of an OAuth error answer.
fn oauth_error_code(body: &str) -> Option<String> {
    serde_json::from_str::<OAuthError>(body).ok().map(|answer| answer.error)
}

/// An OAuth error answer in a line: `error: description`, or the start of the body.
fn oauth_error(body: &str) -> String {
    match serde_json::from_str::<OAuthError>(body) {
        Ok(OAuthError { error, error_description: Some(description) }) => {
            format!("{error}: {description}")
        }
        Ok(OAuthError { error, .. }) => error,
        Err(_) => body.chars().take(200).collect(),
    }
}

/// The code and state in what the user pasted: the whole URL the browser was sent
/// back to, its query, or the bare code.
pub(crate) fn pasted_code(pasted: &str) -> Result<(String, Option<String>), String> {
    let pasted = pasted.trim();
    let query = match Url::parse(pasted) {
        Ok(url) => url.query().unwrap_or_default().to_owned(),
        Err(_) if pasted.contains('=') => pasted.trim_start_matches('?').to_owned(),
        Err(_) if pasted.is_empty() => return Err("nothing was pasted".into()),
        Err(_) => return Ok((pasted.to_owned(), None)),
    };
    let pairs: BTreeMap<String, String> =
        url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
    if let Some(error) = pairs.get("error") {
        let description =
            pairs.get("error_description").map_or(String::new(), |d| format!(": {d}"));
        return Err(format!("the authorization server said {error}{description}"));
    }
    let code = pairs.get("code").ok_or("there is no code in what was pasted")?;
    Ok((code.clone(), pairs.get("state").cloned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_challenge_is_the_s256_of_the_verifier() {
        // RFC 7636, appendix B.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(challenge_of(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let pkce = Pkce::new();
        assert_eq!(pkce.verifier.len(), 43);
        assert_eq!(pkce.challenge, challenge_of(&pkce.verifier));
        assert_ne!(Pkce::new().verifier, pkce.verifier);
    }

    #[test]
    fn bearer_parameters_are_read_among_other_schemes() {
        let value = r#"Basic realm="x", Bearer error="invalid_token", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="read write""#;
        assert_eq!(
            parse_challenge(value),
            Challenge {
                resource_metadata: Some(
                    "https://mcp.example.com/.well-known/oauth-protected-resource".into()
                ),
                scope: Some("read write".into()),
            }
        );
        assert_eq!(
            parse_challenge(r#"Bearer scope=files, realm="a \"b\"""#).scope.as_deref(),
            Some("files")
        );
        let basic_only = parse_challenge(r#"Basic resource_metadata="https://x""#);
        assert_eq!(basic_only, Challenge::default());
    }

    #[test]
    fn well_known_locations_follow_the_spec_order() {
        let url = Url::parse("https://example.com/tenant/mcp").unwrap();
        assert_eq!(
            well_known(&url, "oauth-protected-resource", Placement::Inserted).unwrap(),
            "https://example.com/.well-known/oauth-protected-resource/tenant/mcp"
        );
        assert_eq!(
            well_known(&url, "openid-configuration", Placement::Appended).unwrap(),
            "https://example.com/tenant/mcp/.well-known/openid-configuration"
        );
        let root = Url::parse("https://example.com/").unwrap();
        assert_eq!(well_known(&root, "x", Placement::Inserted), None);
        assert_eq!(
            canonical(&Url::parse("https://example.com/mcp/#a").unwrap()),
            "https://example.com/mcp"
        );
    }

    #[test]
    fn a_resource_of_another_origin_is_refused() {
        let server = Url::parse("https://mcp.example.com/mcp").unwrap();
        assert!(check_resource(&server, "https://mcp.example.com/").is_ok());
        assert!(check_resource(&server, "https://evil.example.com/mcp").is_err());
    }

    #[test]
    fn a_pasted_redirect_gives_its_code_and_state() {
        let pasted = "http://127.0.0.1:4123/oauth/callback?code=abc%2F1&state=xyz";
        assert_eq!(pasted_code(pasted).unwrap(), ("abc/1".into(), Some("xyz".into())));
        assert_eq!(pasted_code(" abc ").unwrap(), ("abc".into(), None));
        assert_eq!(pasted_code("code=c&state=s").unwrap(), ("c".into(), Some("s".into())));
        let refused = pasted_code("http://127.0.0.1/cb?error=access_denied&error_description=no");
        assert_eq!(refused.unwrap_err(), "the authorization server said access_denied: no");
        assert!(pasted_code("").is_err());
    }

    #[test]
    fn the_default_method_follows_the_secret_registration_and_metadata() {
        use McpTokenAuthMethod::{ClientSecretBasic, ClientSecretPost};
        let server = |methods: &[&str]| AuthServer {
            issuer: None,
            authorization_endpoint: "https://auth.example.com/authorize".into(),
            token_endpoint: "https://auth.example.com/token".into(),
            registration_endpoint: None,
            token_endpoint_auth_methods_supported: methods.iter().map(|m| m.to_string()).collect(),
            code_challenge_methods_supported: Vec::new(),
        };
        let client = |secret: Option<&str>, method: Option<&str>| Client {
            id: "c".into(),
            secret: secret.map(str::to_owned),
            auth_method: method.map(str::to_owned),
            registered_for: None,
        };
        let by_hand = client(Some("s"), None);
        assert_eq!(
            auth_attempts(&server(&[]), &client(None, None)),
            (McpTokenAuthMethod::None, None)
        );
        assert_eq!(
            auth_attempts(&server(&[]), &by_hand),
            (ClientSecretBasic, Some(ClientSecretPost))
        );
        let both = server(&["client_secret_post", "client_secret_basic"]);
        assert_eq!(auth_attempts(&both, &by_hand), (ClientSecretBasic, Some(ClientSecretPost)));
        let post_only = server(&["client_secret_post", "none"]);
        assert_eq!(
            auth_attempts(&post_only, &by_hand),
            (ClientSecretPost, Some(ClientSecretBasic))
        );
        let jwt_only = server(&["private_key_jwt"]);
        assert_eq!(auth_attempts(&jwt_only, &by_hand).0, ClientSecretBasic);
        let registered = client(Some("s"), Some("client_secret_post"));
        assert_eq!(auth_attempts(&both, &registered), (ClientSecretPost, Some(ClientSecretBasic)));
        let public = client(Some("s"), Some("none"));
        assert_eq!(auth_attempts(&both, &public), (McpTokenAuthMethod::None, None));
    }

    #[test]
    fn the_authorization_url_carries_pkce_and_the_resource() {
        let server = AuthServer {
            issuer: None,
            authorization_endpoint: "https://auth.example.com/authorize?tenant=1".into(),
            token_endpoint: "https://auth.example.com/token".into(),
            registration_endpoint: None,
            token_endpoint_auth_methods_supported: Vec::new(),
            code_challenge_methods_supported: Vec::new(),
        };
        let url = AuthorizationRequest {
            server: &server,
            client_id: "c",
            redirect_uri: "http://127.0.0.1:1/oauth/callback",
            challenge: "ch",
            state: "st",
            scope: Some("a b"),
            resource: "https://mcp.example.com/mcp",
        }
        .url()
        .unwrap();
        let url = Url::parse(&url).unwrap();
        let pairs: BTreeMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(pairs["tenant"], "1");
        assert_eq!(pairs["code_challenge_method"], "S256");
        assert_eq!(pairs["code_challenge"], "ch");
        assert_eq!(pairs["resource"], "https://mcp.example.com/mcp");
        assert_eq!(pairs["scope"], "a b");
        assert_eq!(pairs["redirect_uri"], "http://127.0.0.1:1/oauth/callback");
    }
}
