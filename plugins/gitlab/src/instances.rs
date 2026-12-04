//! The GitLab servers the user named, and which of them a remote points to.

use crate::remote::{self, Remote};

pub const DEFAULT_SECRET: &str = "GITLAB_TOKEN";
/// What the manifest's `secrets` permission allows: any other name is refused by
/// the host, so it is refused here first, with a message that says why.
pub const SECRET_PREFIX: &str = "GITLAB_";
pub const DEFAULT_INSTANCES: &str = "https://gitlab.com";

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

/// The `instances` setting: entries separated by commas, semicolons or new lines,
/// each a base URL optionally followed by a space and the secret's name.
///
/// `https://gitlab.com, https://gitlab.example.com GITLAB_WORK_TOKEN`
pub fn parse(setting: &str) -> Result<Vec<Instance>, String> {
    let mut instances: Vec<Instance> = Vec::new();
    for entry in setting.split([',', ';', '\n']).map(str::trim).filter(|e| !e.is_empty()) {
        let mut words = entry.split_whitespace();
        let url = words.next().unwrap_or_default();
        let secret = words.next().unwrap_or(DEFAULT_SECRET).to_owned();
        if let Some(extra) = words.next() {
            return Err(format!(
                "{entry:?}: expected a URL and a secret's name, found {extra:?} too"
            ));
        }
        if !secret.starts_with(SECRET_PREFIX) || !valid_secret_name(&secret) {
            return Err(format!(
                "{secret:?} cannot hold the token of {url}: the plugin may read only secrets \
                 named {SECRET_PREFIX}…, letters, digits and _"
            ));
        }
        let instance = instance(url, secret)?;
        if instances.iter().any(|known| known.host == instance.host) {
            return Err(format!("{} is named twice", instance.host));
        }
        instances.push(instance);
    }
    Ok(instances)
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
