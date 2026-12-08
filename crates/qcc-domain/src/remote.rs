//! Where a git remote points: the host and the project's path on it.

/// A remote URL taken apart. Credentials in it are dropped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remote {
    /// `https`, `http`, `ssh`, `git`; `ssh` for the scp-like `git@host:path`.
    pub scheme: String,
    /// Lowercase.
    pub host: String,
    pub port: Option<u16>,
    /// Without slashes at either end and without `.git`: `group/sub/project`.
    pub path: String,
}

impl Remote {
    /// The same repository whichever way it is reached (ssh or https, any user, any
    /// port): `github.com/owner/repo`, in lowercase, as forges treat paths.
    pub fn key(&self) -> String {
        format!("{}/{}", self.host, self.path).to_lowercase()
    }
}

/// Parse the forms git accepts for a remote on a server:
///
/// - `ssh://git@host:2222/group/project.git`, `git+ssh://…`, `ssh+git://…`
/// - `git@host:group/sub/project.git` (scp-like: no scheme, a colon before any slash)
/// - `https://host:8443/group/project.git`, `http://…`, `git://…`, with or without
///   `user:password@`
///
/// A local path (`/srv/repo.git`, `../repo`, `file://…`) is `None`.
pub fn parse(url: &str) -> Option<Remote> {
    let url = url.trim();
    let (scheme, rest) = match url.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
        None => return scp_like(url),
    };
    let scheme = match scheme.as_str() {
        "git+ssh" | "ssh+git" => "ssh".to_owned(),
        "ssh" | "https" | "http" | "git" => scheme,
        _ => return None,
    };
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let authority = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let (host, port) = host_and_port(authority)?;
    Some(Remote { scheme, host, port, path: project_path(path)? })
}

/// `[user@]host:path`, git's shorthand for ssh. A colon after the first slash
/// makes it a local path.
fn scp_like(url: &str) -> Option<Remote> {
    let (authority, path) = url.split_once(':')?;
    if authority.contains('/') || authority.is_empty() {
        return None;
    }
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return None;
    }
    Some(Remote {
        scheme: "ssh".to_owned(),
        host: host.to_ascii_lowercase(),
        port: None,
        path: project_path(path)?,
    })
}

/// `host`, `host:port`, `[::1]:port`.
fn host_and_port(authority: &str) -> Option<(String, Option<u16>)> {
    let (host, port) = if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        (host, after.strip_prefix(':'))
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        }
    };
    if host.is_empty() {
        return None;
    }
    let port = match port {
        Some("") | None => None,
        Some(port) => Some(port.parse().ok()?),
    };
    Some((host.to_ascii_lowercase(), port))
}

fn project_path(path: &str) -> Option<String> {
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path).trim_end_matches('/');
    (!path.is_empty()).then(|| path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn remote(scheme: &str, host: &str, port: Option<u16>, path: &str) -> Option<Remote> {
        Some(Remote { scheme: scheme.into(), host: host.into(), port, path: path.into() })
    }

    #[test]
    fn every_form_of_a_server_remote() {
        let cases = [
            (
                "git@gitlab.com:group/project.git",
                remote("ssh", "gitlab.com", None, "group/project"),
            ),
            (
                "git@gitlab.example.com:group/sub/deeper/project.git",
                remote("ssh", "gitlab.example.com", None, "group/sub/deeper/project"),
            ),
            ("gitlab.com:group/project", remote("ssh", "gitlab.com", None, "group/project")),
            (
                "ssh://git@gitlab.example.com:2222/group/sub/project.git",
                remote("ssh", "gitlab.example.com", Some(2222), "group/sub/project"),
            ),
            (
                "ssh://git@GitLab.Example.com/group/project",
                remote("ssh", "gitlab.example.com", None, "group/project"),
            ),
            (
                "git+ssh://git@gitlab.com/group/project.git",
                remote("ssh", "gitlab.com", None, "group/project"),
            ),
            (
                "https://gitlab.example.com:8443/group/sub/project.git",
                remote("https", "gitlab.example.com", Some(8443), "group/sub/project"),
            ),
            (
                "https://oauth2:glpat-xyz@gitlab.com/group/project.git/",
                remote("https", "gitlab.com", None, "group/project"),
            ),
            ("http://localhost:8929/a/b", remote("http", "localhost", Some(8929), "a/b")),
            ("ssh://git@[::1]:2222/a/b.git", remote("ssh", "::1", Some(2222), "a/b")),
            (
                "  git@gitlab.com:group/project.git\n",
                remote("ssh", "gitlab.com", None, "group/project"),
            ),
        ];
        for (url, expected) in cases {
            assert_eq!(parse(url), expected, "{url}");
        }
    }

    #[test]
    fn one_repository_has_one_key_however_it_is_reached() {
        let keys: Vec<String> = [
            "git@github.com:Owner/Repo.git",
            "https://user:token@github.com/owner/repo",
            "ssh://git@github.com:22/owner/repo.git",
        ]
        .iter()
        .map(|url| parse(url).unwrap().key())
        .collect();
        assert!(keys.iter().all(|key| key == "github.com/owner/repo"), "{keys:?}");
    }

    #[test]
    fn local_paths_and_odd_urls_are_not_remotes_on_a_server() {
        for url in [
            "/srv/git/project.git",
            "../project",
            "./a:b",
            "file:///srv/git/project.git",
            "https://gitlab.com/",
            "https://gitlab.com",
            "git@gitlab.com:",
            "ftp://gitlab.com/a/b",
            "https://gitlab.com:port/a/b",
            "",
        ] {
            assert_eq!(parse(url), None, "{url}");
        }
    }
}
