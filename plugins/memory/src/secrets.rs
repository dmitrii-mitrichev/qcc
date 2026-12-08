//! Keeping credentials out of the memory. An entry reaches every session of its
//! project, so a token in it would too; what looks like one is refused on saving.
//! The checks are plain patterns: well-known token prefixes, private keys, JWTs,
//! credentials in URLs and `password = …` assignments.

/// Prefixes of tokens that services hand out, and how long the rest is at least.
const TOKEN_PREFIXES: &[(&str, usize)] = &[
    ("ghp_", 20),
    ("gho_", 20),
    ("ghu_", 20),
    ("ghs_", 20),
    ("ghr_", 20),
    ("github_pat_", 20),
    ("glpat-", 16),
    ("gldt-", 16),
    ("sk-ant-", 20),
    ("sk-proj-", 20),
    ("sk-", 32),
    ("xoxb-", 16),
    ("xoxp-", 16),
    ("xoxa-", 16),
    ("xapp-", 16),
    ("AKIA", 16),
    ("ASIA", 16),
    ("AIza", 30),
    ("hf_", 30),
    ("npm_", 30),
    ("pypi-", 30),
    ("dop_v1_", 30),
    ("sk_live_", 16),
    ("rk_live_", 16),
];

/// Names whose value is a credential when one is assigned to them.
const SECRET_NAMES: &[&str] = &[
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "apikey",
    "api_key",
    "api-key",
    "access_key",
    "access-key",
    "client_secret",
    "client-secret",
    "private_key",
];

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// What in `text` looks like a credential, in a few words; `None` if nothing does.
pub fn find(text: &str) -> Option<String> {
    if text.contains("-----BEGIN") && text.contains("PRIVATE KEY") {
        return Some("a private key".into());
    }
    for (start, _) in text.char_indices() {
        // Only at the start of a word: `task-ab…` is not a token.
        let previous = text[..start].chars().next_back();
        if previous.is_some_and(token_char) {
            continue;
        }
        let rest = &text[start..];
        for (prefix, min) in TOKEN_PREFIXES {
            if let Some(tail) = rest.strip_prefix(prefix) {
                let len = tail.chars().take_while(|c| token_char(*c)).count();
                let mixed = tail.chars().take(len).any(|c| c.is_ascii_digit());
                if len >= *min && mixed {
                    return Some(format!("a token starting with {prefix}"));
                }
            }
        }
        if let Some(reason) = jwt(rest) {
            return Some(reason);
        }
    }
    url_credentials(text).or_else(|| assignment(text))
}

fn jwt(text: &str) -> Option<String> {
    let token: String = text.chars().take_while(|c| token_char(*c) || *c == '.').collect();
    let parts: Vec<&str> = token.split('.').collect();
    (parts.len() == 3
        && parts[0].starts_with("eyJ")
        && parts[1].starts_with("eyJ")
        && parts.iter().all(|part| part.len() >= 10))
    .then(|| "a JSON web token".into())
}

/// `scheme://user:password@host`.
fn url_credentials(text: &str) -> Option<String> {
    for (index, _) in text.match_indices("://") {
        let rest = &text[index + 3..];
        let authority: &str = rest.split(['/', ' ', '\n', '\t', '"', '\'']).next().unwrap_or("");
        let Some((userinfo, _host)) = authority.rsplit_once('@') else { continue };
        if let Some((_user, password)) = userinfo.split_once(':')
            && password.len() >= 3
            && !placeholder(password)
        {
            return Some("a password in a URL".into());
        }
    }
    None
}

/// `password = hunter2`, `"api_key": "…"`, `TOKEN=…`.
fn assignment(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    for name in SECRET_NAMES {
        for (index, _) in lower.match_indices(name) {
            let before = lower[..index].chars().next_back();
            if before.is_some_and(|c| c.is_ascii_alphanumeric()) {
                continue;
            }
            let rest = &text[index + name.len()..];
            // `GITHUB_TOKEN=…`: the name may end a longer one, but nothing may follow it.
            let rest = rest.trim_start_matches(['"', '\'']);
            let Some(rest) = rest.trim_start().strip_prefix(['=', ':']) else { continue };
            let value: String = rest
                .trim_start()
                .trim_start_matches(['"', '\''])
                .chars()
                .take_while(|c| !c.is_whitespace() && !matches!(c, '"' | '\'' | ',' | ';'))
                .collect();
            if value.len() >= 8 && !placeholder(&value) {
                return Some(format!("a value assigned to {name}"));
            }
        }
    }
    None
}

/// Words that stand for a value rather than being one: `<token>`, `$TOKEN`, `***`.
fn placeholder(value: &str) -> bool {
    let lower = value.to_lowercase();
    value.starts_with(['<', '$', '{', '%', '*', '['])
        || value.chars().all(|c| matches!(c, '*' | 'x' | 'X' | '.' | '-' | '_'))
        || ["example", "placeholder", "redacted", "changeme", "your", "secret-name"]
            .iter()
            .any(|word| lower.contains(word))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_found() {
        for text in [
            "use ghp_abcdefghijklmnopqrst1234 for the API",
            "glpat-AbCdEfGh12345678xyz",
            "key: AKIAABCDEFGH12345678",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc",
            "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
            "clone https://bob:s3cretpass@gitlab.example.com/a/b.git",
            "set password = hunter2hunter2",
            r#"{"api_key": "abcd1234efgh5678"}"#,
            "GITHUB_TOKEN=abcd1234efgh5678",
            "sk-ant-api03-abcdefghijklmnop1234567890",
        ] {
            assert!(find(text).is_some(), "{text}");
        }
    }

    #[test]
    fn talk_about_credentials_is_not_one() {
        for text in [
            "The token comes from the GITLAB_TOKEN secret; run `qcc secret exec`",
            "password = <ask the user>",
            "api_key: $OPENAI_API_KEY",
            "TOKEN=****",
            "the branch task-abcdefghijklmnopqrstuvwxyz1234 is merged",
            "https://gitlab.com/group/project and git@github.com:o/r.git",
            "sk-learn is a library; disk-encryption is on",
            "Run tests with `cargo test`; token budget is 2000",
        ] {
            assert_eq!(find(text), None, "{text}");
        }
    }
}
