//! Codex's sign-in, `~/.codex/auth.json`, as Codex writes it. Codex refreshes its
//! tokens itself; the refresh token is single-use, so refreshing it here would race
//! the CLI and sign the user out. An expired token only makes the plugin not ready.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;

/// Relative to the home folder; `CODEX_HOME` elsewhere is out of the plugin's reach.
pub const AUTH_FILE: &str = ".codex/auth.json";

/// A token this close to its end is taken as ended: a recording may take a while.
const EXPIRY_MARGIN_SECS: u64 = 60;

/// How the requests are signed. Values are secrets: never logged.
#[derive(Clone, PartialEq, Eq)]
pub enum SignIn {
    ChatGpt { access_token: String, account_id: Option<String> },
    ApiKey(String),
}

impl std::fmt::Debug for SignIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::ChatGpt { .. } => "ChatGpt(..)",
            Self::ApiKey(_) => "ApiKey(..)",
        })
    }
}

/// The sign-in in `text`, the file's contents (none when there is no file), or why
/// there is no usable one, in a sentence for the user. `now` is in Unix seconds.
pub fn sign_in(text: Option<&str>, now: u64) -> Result<SignIn, String> {
    let Some(text) = text else {
        return Err("Sign in to Codex first: run `codex login`.".into());
    };
    let auth: Value = serde_json::from_str(text)
        .map_err(|_| format!("Codex's sign-in file ~/{AUTH_FILE} could not be read."))?;
    let api_key = auth
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .filter(|key| !key.trim().is_empty())
        .map(|key| SignIn::ApiKey(key.trim().to_owned()));
    let tokens = auth.get("tokens").filter(|tokens| tokens.is_object());
    let mode = auth.get("auth_mode").and_then(Value::as_str).unwrap_or_default();
    // An API key wins only when Codex itself was signed in with it, or has nothing else.
    if mode.eq_ignore_ascii_case("apikey") || tokens.is_none() {
        return api_key.ok_or_else(|| "Sign in to Codex first: run `codex login`.".into());
    }
    let tokens = tokens.expect("checked above");
    let access_token = tokens
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .ok_or("Sign in to Codex first: run `codex login`.")?;
    match expiry(access_token) {
        Some(exp) if exp <= now + EXPIRY_MARGIN_SECS => {
            return Err(
                "Your Codex session has expired: run `codex` to renew it, or `codex login`.".into(),
            );
        }
        _ => {}
    }
    let account_id = tokens
        .get("account_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    Ok(SignIn::ChatGpt { access_token: access_token.to_owned(), account_id })
}

/// The `exp` claim of a JWT, in Unix seconds. None when the token says nothing of
/// it: the server is then the judge.
fn expiry(jwt: &str) -> Option<u64> {
    let payload = jwt.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims.get("exp")?.as_u64()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000;

    fn jwt(claims: &str) -> String {
        format!("e30.{}.c2ln", URL_SAFE_NO_PAD.encode(claims))
    }

    fn chatgpt(token: &str) -> String {
        serde_json::json!({
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": null,
            "tokens": {"id_token": "x", "access_token": token, "refresh_token": "r", "account_id": "acc"},
        })
        .to_string()
    }

    #[test]
    fn a_live_chatgpt_token_signs_requests() {
        let token = jwt(&format!(r#"{{"exp":{}}}"#, NOW + 3600));
        let sign_in = sign_in(Some(&chatgpt(&token)), NOW).unwrap();
        assert_eq!(
            sign_in,
            SignIn::ChatGpt { access_token: token, account_id: Some("acc".into()) }
        );
    }

    #[test]
    fn an_ended_token_asks_to_renew_the_session() {
        for exp in [NOW - 10, NOW + 30] {
            let token = jwt(&format!(r#"{{"exp":{exp}}}"#));
            let error = sign_in(Some(&chatgpt(&token)), NOW).unwrap_err();
            assert!(error.contains("expired"), "{error}");
        }
    }

    #[test]
    fn a_token_without_an_end_is_left_to_the_server() {
        let token = jwt(r#"{"sub":"x"}"#);
        assert!(matches!(sign_in(Some(&chatgpt(&token)), NOW), Ok(SignIn::ChatGpt { .. })));
        assert!(matches!(sign_in(Some(&chatgpt("opaque")), NOW), Ok(SignIn::ChatGpt { .. })));
    }

    #[test]
    fn an_api_key_sign_in_uses_the_key() {
        let text = r#"{"auth_mode":"apikey","OPENAI_API_KEY":"sk-test"}"#;
        assert_eq!(sign_in(Some(text), NOW).unwrap(), SignIn::ApiKey("sk-test".into()));
        let without_mode = r#"{"OPENAI_API_KEY":"sk-test"}"#;
        assert_eq!(sign_in(Some(without_mode), NOW).unwrap(), SignIn::ApiKey("sk-test".into()));
    }

    #[test]
    fn no_sign_in_says_how_to_get_one() {
        for text in [None, Some(r#"{"OPENAI_API_KEY":null}"#), Some(r#"{"tokens":{}}"#)] {
            let error = sign_in(text, NOW).unwrap_err();
            assert!(error.contains("codex login"), "{error}");
        }
        assert!(sign_in(Some("not json"), NOW).unwrap_err().contains("could not be read"));
    }

    #[test]
    fn debug_output_hides_the_secrets() {
        let shown = format!("{:?}", SignIn::ApiKey("sk-secret".into()));
        assert!(!shown.contains("sk-secret"));
    }
}
