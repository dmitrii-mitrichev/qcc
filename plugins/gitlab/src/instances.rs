//! The GitLab servers the user named, and which of them a remote points to.

use std::collections::BTreeMap;

use crate::remote::{self, Remote};

pub const DEFAULT_SECRET: &str = "GITLAB_TOKEN";
/// What the manifest's `secrets` permission allows: any other name is refused by
/// the host, so it is refused here first, with a message that says why.
pub const SECRET_PREFIX: &str = "GITLAB_";
pub const DEFAULT_INSTANCES: &str = r#"[{"url":"https://gitlab.com"}]"#;
/// Columns of the `instances` setting.
pub const URL: &str = "url";
pub const TOKEN: &str = "token";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Instance {
    /// Where the API lives, without a slash at the end: `https://gitlab.example.com`
    /// or, for GitLab under a path, `https://example.com/gitlab`.
    pub url: String,
    /// Lowercase; remotes are matched by it.
    pub host: String,
    /// The path GitLab is served under, without slashes at either end; usually empty.
    pub prefix: String,
    /// The name of the secret holding the token.
    pub secret: String,
}

/// A remote matched to an instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Project<'a> {
    pub instance: &'a Instance,
    /// `group/sub/project`.
    pub path: String,
}

/// The `instances` setting: rows of a URL and the name of the secret with its
/// token, as the daemon keeps them (`[{"url": "…", "token": "GITLAB_WORK"}]`), or
/// written the short way, as settings set before they were rows still are:
/// `https://gitlab.com, https://gitlab.example.com GITLAB_WORK_TOKEN`.
pub fn parse(setting: &str) -> Result<Vec<Instance>, String> {
    let mut instances: Vec<Instance> = Vec::new();
    for (url, secret) in rows(setting)? {
        let secret = secret.unwrap_or_else(|| DEFAULT_SECRET.to_owned());
        if !secret.starts_with(SECRET_PREFIX) || !valid_secret_name(&secret) {
            return Err(format!(
                "{secret:?} cannot hold the token of {url}: the plugin may read only secrets \
                 named {SECRET_PREFIX}…, letters, digits and _"
            ));
        }
        let instance = instance(&url, secret)?;
        if instances.iter().any(|known| known.host == instance.host) {
            return Err(format!("{} is named twice", instance.host));
        }
        instances.push(instance);
    }
    Ok(instances)
}

/// Each row's URL and secret name, if it names one.
fn rows(setting: &str) -> Result<Vec<(String, Option<String>)>, String> {
    let filled = |cell: Option<String>| cell.filter(|cell| !cell.trim().is_empty());
    if setting.trim_start().starts_with(['[', '{']) {
        let rows: Vec<BTreeMap<String, String>> = serde_json::from_str(setting)
            .map_err(|error| format!("not a list of instances: {error}"))?;
        return rows
            .into_iter()
            .filter_map(|mut row| {
                let token = filled(row.remove(TOKEN)).map(|token| token.trim().to_owned());
                match filled(row.remove(URL)) {
                    Some(url) => Some(Ok((url.trim().to_owned(), token))),
                    None if token.is_none() => None,
                    None => {
                        Some(Err(format!("the token {} has no URL", token.unwrap_or_default())))
                    }
                }
            })
            .collect();
    }
    let mut rows = Vec::new();
    for entry in setting.split([',', ';', '\n']).map(str::trim).filter(|e| !e.is_empty()) {
        let mut words = entry.split_whitespace();
        let url = words.next().unwrap_or_default().to_owned();
        let secret = words.next().map(str::to_owned);
        if let Some(extra) = words.next() {
            return Err(format!(
                "{entry:?}: expected a URL and a secret's name, found {extra:?} too"
            ));
        }
        rows.push((url, secret));
    }
    Ok(rows)
}

/// The setting in its short form with one more instance, which uses the default
/// token: what to give `qcc plugin set` to add it.
pub fn with_added(instances: &[Instance], url: &str) -> String {
    let known = instances.iter().map(|instance| {
        if instance.secret == DEFAULT_SECRET {
            instance.url.clone()
        } else {
            format!("{} {}", instance.url, instance.secret)
        }
    });
    known.chain([url.to_owned()]).collect::<Vec<_>>().join(", ")
}

fn instance(url: &str, secret: String) -> Result<Instance, String> {
    let bad = || format!("{url:?} is not the http or https URL of a GitLab");
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("https://") && !lower.starts_with("http://") {
        return Err(bad());
    }
    let url = url.trim_end_matches('/');
    // The parser wants a path; a bare server is fine here.
    let parsed = remote::parse(&format!("{url}/x")).ok_or_else(bad)?;
    let prefix = parsed.path.strip_suffix("x").unwrap_or_default().trim_matches('/').to_owned();
    if url.contains('@') || url.contains('?') || url.contains('#') {
        return Err(bad());
    }
    Ok(Instance { url: url.to_owned(), host: parsed.host, prefix, secret })
}

fn valid_secret_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The instance `remote` is on, and the project's path there. Remotes are matched
/// by host alone: the SSH port and the web port of one GitLab usually differ.
pub fn find<'a>(instances: &'a [Instance], remote: &Remote) -> Option<Project<'a>> {
    let instance = instances.iter().find(|instance| instance.host == remote.host)?;
    // An http(s) remote of a GitLab under a path carries that path too; an SSH one
    // does not.
    let path = match remote.scheme.as_str() {
        "https" | "http" if !instance.prefix.is_empty() => remote
            .path
            .strip_prefix(&instance.prefix)
            .and_then(|rest| rest.strip_prefix('/'))
            .unwrap_or(&remote.path),
        _ => &remote.path,
    };
    Some(Project { instance, path: path.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instances_with_their_secrets() {
        let instances = parse(
            "https://gitlab.com, https://GitLab.Example.com/ GITLAB_WORK_TOKEN;\n\
             http://example.org/gitlab GITLAB_HOME",
        )
        .unwrap();
        let shown: Vec<(&str, &str, &str, &str)> = instances
            .iter()
            .map(|i| (i.url.as_str(), i.host.as_str(), i.prefix.as_str(), i.secret.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("https://gitlab.com", "gitlab.com", "", "GITLAB_TOKEN"),
                ("https://GitLab.Example.com", "gitlab.example.com", "", "GITLAB_WORK_TOKEN"),
                ("http://example.org/gitlab", "example.org", "gitlab", "GITLAB_HOME"),
            ]
        );
        assert_eq!(parse("").unwrap(), []);
        assert_eq!(parse(DEFAULT_INSTANCES).unwrap()[0].secret, DEFAULT_SECRET);
    }

    #[test]
    fn rows_as_the_daemon_keeps_them_read_like_the_short_form() {
        let rows = r#"[
            {"url": "https://gitlab.com"},
            {"url": "https://GitLab.Example.com/", "token": "GITLAB_WORK_TOKEN"},
            {"url": "http://example.org/gitlab", "token": " "},
            {}
        ]"#;
        let short = "https://gitlab.com, https://GitLab.Example.com/ GITLAB_WORK_TOKEN, \
                     http://example.org/gitlab";
        assert_eq!(parse(rows).unwrap(), parse(short).unwrap());
        assert_eq!(parse("[]").unwrap(), []);
        for (setting, reason) in [
            (r#"[{"token": "GITLAB_A"}]"#, "the token GITLAB_A has no URL"),
            (r#"[{"url": "https://a.example", "token": "MY_TOKEN"}]"#, "may read only secrets"),
            (r#"[{"url": "gitlab.com"}]"#, "is not the http or https URL"),
            (r#"{"url": "https://gitlab.com"}"#, "not a list of instances"),
        ] {
            let error = parse(setting).unwrap_err();
            assert!(error.contains(reason), "{setting}: {error}");
        }
    }

    #[test]
    fn what_cannot_be_an_instance_is_refused_with_the_reason() {
        for (setting, reason) in [
            ("gitlab.com", "is not the http or https URL"),
            ("ssh://gitlab.com", "is not the http or https URL"),
            ("https://user:pw@gitlab.com", "is not the http or https URL"),
            ("https://gitlab.com MY_TOKEN", "may read only secrets named GITLAB_"),
            ("https://gitlab.com GITLAB-TOKEN", "may read only secrets named GITLAB_"),
            ("https://gitlab.com GITLAB_A extra", "found \"extra\" too"),
            ("https://gitlab.com, https://gitlab.com/ GITLAB_B", "named twice"),
        ] {
            let error = parse(setting).unwrap_err();
            assert!(error.contains(reason), "{setting}: {error}");
        }
    }

    #[test]
    fn an_instance_is_added_to_the_short_form() {
        let instances = parse(
            r#"[{"url":"https://gitlab.com"},{"url":"https://a.example","token":"GITLAB_A"}]"#,
        )
        .unwrap();
        assert_eq!(
            with_added(&instances, "https://b.example"),
            "https://gitlab.com, https://a.example GITLAB_A, https://b.example"
        );
    }

    #[test]
    fn a_remote_is_matched_to_its_instance_by_host() {
        let instances = parse(
            "https://gitlab.com, https://example.org/gitlab GITLAB_ORG, https://git.corp:8443",
        )
        .unwrap();
        let cases = [
            (
                "git@gitlab.com:group/sub/project.git",
                Some(("https://gitlab.com", "group/sub/project")),
            ),
            ("https://gitlab.com/group/project.git", Some(("https://gitlab.com", "group/project"))),
            (
                "https://example.org/gitlab/team/project.git",
                Some(("https://example.org/gitlab", "team/project")),
            ),
            (
                "git@example.org:team/project.git",
                Some(("https://example.org/gitlab", "team/project")),
            ),
            ("ssh://git@git.corp:2222/a/b.git", Some(("https://git.corp:8443", "a/b"))),
            ("git@github.com:group/project.git", None),
            ("https://gitlab.com.evil.net/group/project.git", None),
        ];
        for (url, expected) in cases {
            let remote = remote::parse(url).unwrap();
            let found = find(&instances, &remote);
            let found = found.as_ref().map(|p| (p.instance.url.as_str(), p.path.as_str()));
            assert_eq!(found, expected, "{url}");
        }
    }
}
