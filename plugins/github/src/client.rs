//! The GitHub API as every feature of the plugin talks to it: the forge's
//! description, where the API of an instance is, how the token is sent, what a
//! failed answer means and when GitHub asks to slow down.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use qcc_forge::tracker::{DEFAULT_RETRY_AFTER, header, retry_after};
use qcc_forge::{Forge, Instance};
use qcc_plugin_sdk::types::HttpReply;
use serde::Deserialize;

pub const FORGE: Forge = Forge {
    name: "GitHub",
    plugin: "github",
    secret_prefix: "GITHUB_",
    default_secret: "GITHUB_TOKEN",
    default_instances: r#"[{"url":"https://github.com"}]"#,
    setting_example: "https://github.com, https://github.example.com GITHUB_WORK_TOKEN",
    token_kind: "that may read the repository's pull requests",
};

/// The GraphQL endpoint of an instance: github.com's API has a host of its own,
/// and so has each GitHub Enterprise Cloud with data residency (`*.ghe.com`);
/// GitHub Enterprise Server serves it under `/api` of the server itself.
pub fn graphql_url(instance: &Instance) -> String {
    if instance.host == "github.com" {
        "https://api.github.com/graphql".to_owned()
    } else if instance.host.ends_with(".ghe.com") {
        format!("https://api.{}/graphql", instance.host)
    } else {
        format!("{}/api/graphql", instance.url)
    }
}

/// Classic and fine-grained personal access tokens, and the tokens of `gh`.
pub fn auth(token: &str) -> Vec<(String, String)> {
    vec![("Authorization".into(), format!("bearer {token}"))]
}

/// Whether GitHub refused for the rate limit, which it also says with a 403.
fn rate_limited(reply: &HttpReply) -> bool {
    reply.status == 429
        || (reply.status == 403
            && (header(&reply.headers, "retry-after").is_some()
                || header(&reply.headers, "x-ratelimit-remaining") == Some("0")))
}

/// What a failed answer says, for the panel: GitHub puts it in `message`.
pub fn error_message(reply: &HttpReply) -> String {
    #[derive(Deserialize)]
    struct Raw {
        message: Option<String>,
    }
    let said = serde_json::from_slice::<Raw>(&reply.body).ok().and_then(|raw| raw.message);
    let status = reply.status;
    let hint = match status {
        _ if rate_limited(reply) => "too many requests: GitHub asks to wait",
        401 => "the token was refused: it may be wrong, expired or revoked",
        403 => "the token may not read this repository",
        404 => "no GitHub API at this URL",
        500..=599 => "GitHub failed to answer",
        _ => "GitHub refused the request",
    };
    match said {
        Some(said) if !said.is_empty() => format!("{hint} ({status}: {said})"),
        _ => format!("{hint} ({status})"),
    }
}

/// How long to leave GitHub alone: as long as `Retry-After` says (secondary rate
/// limits), or until `X-RateLimit-Reset` when the hour's requests are spent. A
/// GraphQL answer over the limit can come with 200, so the status is not enough.
pub fn slow_down(reply: &HttpReply) -> Option<Duration> {
    if matches!(reply.status, 403 | 429)
        && let Some(wait) = retry_after(&reply.headers)
    {
        return Some(wait);
    }
    if header(&reply.headers, "x-ratelimit-remaining").map(str::trim) == Some("0") {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        return Some(until_reset(&reply.headers, now).unwrap_or(DEFAULT_RETRY_AFTER));
    }
    (reply.status == 429).then_some(DEFAULT_RETRY_AFTER)
}

/// `X-RateLimit-Reset` is a time in seconds since the epoch; capped, so a wrong
/// header or clock does not silence the panel for good.
fn until_reset(headers: &[(String, String)], now: u64) -> Option<Duration> {
    let reset: u64 = header(headers, "x-ratelimit-reset")?.trim().parse().ok()?;
    Some(Duration::from_secs(reset.saturating_sub(now).clamp(1, 3600)))
}

#[cfg(test)]
mod tests {
    use qcc_forge::instances;

    use super::*;

    fn reply(status: u16, headers: &[(&str, &str)], body: &str) -> HttpReply {
        HttpReply {
            status,
            headers: headers.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect(),
            body: body.as_bytes().to_vec(),
        }
    }

    #[test]
    fn the_api_of_github_com_of_ghe_com_and_of_a_server() {
        let instances = instances::parse(
            &FORGE,
            "https://github.com, https://octo.ghe.com GITHUB_CLOUD, \
             https://github.example.com:8443/ GITHUB_WORK, http://example.org/github GITHUB_HOME",
        )
        .unwrap();
        let urls: Vec<String> = instances.iter().map(graphql_url).collect();
        assert_eq!(
            urls,
            [
                "https://api.github.com/graphql",
                "https://api.octo.ghe.com/graphql",
                "https://github.example.com:8443/api/graphql",
                "http://example.org/github/api/graphql",
            ]
        );
    }

    #[test]
    fn remotes_of_github_com_and_of_enterprise_servers() {
        let instances = instances::parse(
            &FORGE,
            "https://github.com, https://github.example.com GITHUB_WORK, https://octo.ghe.com GITHUB_CLOUD",
        )
        .unwrap();
        let cases = [
            (
                "git@github.com:octo-org/hello-world.git",
                Some(("https://github.com", "octo-org/hello-world")),
            ),
            (
                "https://github.com/octo-org/hello-world",
                Some(("https://github.com", "octo-org/hello-world")),
            ),
            (
                "https://x-access-token:ghs_secret@github.com/octo-org/hello-world.git",
                Some(("https://github.com", "octo-org/hello-world")),
            ),
            ("ssh://git@ssh.github.com:443/octo-org/hello-world.git", None),
            (
                "git@github.example.com:team/service.git",
                Some(("https://github.example.com", "team/service")),
            ),
            (
                "https://GitHub.Example.com/team/service.git",
                Some(("https://github.example.com", "team/service")),
            ),
            ("git@octo.ghe.com:octo/app.git", Some(("https://octo.ghe.com", "octo/app"))),
            ("git@gitlab.com:group/project.git", None),
        ];
        for (url, expected) in cases {
            let remote = qcc_forge::remote::parse(url).unwrap();
            let found = instances::find(&instances, &remote);
            let found = found.as_ref().map(|p| (p.instance.url.as_str(), p.path.as_str()));
            assert_eq!(found, expected, "{url}");
        }
    }

    #[test]
    fn a_failure_says_what_github_said_and_what_it_likely_means() {
        let said = r#"{"message":"Bad credentials","documentation_url":"https://docs.github.com/graphql"}"#;
        assert_eq!(
            error_message(&reply(401, &[], said)),
            "the token was refused: it may be wrong, expired or revoked (401: Bad credentials)"
        );
        assert_eq!(
            error_message(&reply(
                403,
                &[("X-RateLimit-Remaining", "0")],
                r#"{"message":"API rate limit exceeded for user ID 1."}"#
            )),
            "too many requests: GitHub asks to wait (403: API rate limit exceeded for user ID 1.)"
        );
        assert_eq!(
            error_message(&reply(
                403,
                &[],
                r#"{"message":"Resource not accessible by personal access token"}"#
            )),
            "the token may not read this repository (403: Resource not accessible by personal access token)"
        );
        assert_eq!(error_message(&reply(502, &[], "<html>")), "GitHub failed to answer (502)");
    }

    #[test]
    fn github_is_left_alone_for_as_long_as_it_asks() {
        assert_eq!(
            slow_down(&reply(403, &[("retry-after", "30")], "")),
            Some(Duration::from_secs(30))
        );
        assert_eq!(slow_down(&reply(429, &[], "")), Some(DEFAULT_RETRY_AFTER));
        assert_eq!(
            slow_down(&reply(200, &[("x-ratelimit-remaining", "0")], "")),
            Some(DEFAULT_RETRY_AFTER)
        );
        assert_eq!(slow_down(&reply(200, &[("x-ratelimit-remaining", "4999")], "")), None);
        assert_eq!(slow_down(&reply(403, &[], "")), None);

        let headers = |reset: &str| vec![("X-RateLimit-Reset".to_owned(), reset.to_owned())];
        assert_eq!(until_reset(&headers("1000120"), 1_000_000), Some(Duration::from_secs(120)));
        assert_eq!(until_reset(&headers("999"), 1_000_000), Some(Duration::from_secs(1)));
        assert_eq!(until_reset(&headers("9999999999"), 1_000_000), Some(Duration::from_secs(3600)));
        assert_eq!(until_reset(&[], 1_000_000), None);
    }
}
