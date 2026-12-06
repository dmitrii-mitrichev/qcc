//! What the gateway checks before it lets a request in: device tokens, the rate of
//! failed attempts, and the `Host` and `Origin` a browser sends.

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::time::{Duration, Instant};

use base64::Engine as _;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

const TOKEN_BYTES: usize = 32;

/// A new device token: 256 random bits, URL-safe so it fits a link's fragment.
pub(crate) fn new_token() -> String {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).expect("the system has a source of randomness");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// What is stored instead of a token. The token is random and long, so a fast hash
/// is enough: there is nothing to guess from a dictionary.
pub(crate) fn token_hash(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The id of the device whose hash the token matches. Every hash is compared, in
/// constant time, so how long it takes says nothing about how close a guess was.
pub(crate) fn find_device<'a>(
    token: &str,
    devices: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Option<String> {
    let presented = token_hash(token);
    let mut found = None;
    for (id, hash) in devices {
        let same: bool = presented.as_bytes().ct_eq(hash.as_bytes()).into();
        if same && found.is_none() {
            found = Some(id.to_owned());
        }
    }
    found
}

/// Counts failed token checks and refuses further attempts once there were too many:
/// from one address, or from all of them together.
pub(crate) struct Limiter {
    window: Duration,
    per_address: usize,
    overall: usize,
    failures: HashMap<IpAddr, VecDeque<Instant>>,
    all: VecDeque<Instant>,
}

impl Limiter {
    pub(crate) fn new(window: Duration, per_address: usize, overall: usize) -> Self {
        Self { window, per_address, overall, failures: HashMap::new(), all: VecDeque::new() }
    }

    /// How long until `address` may try again, if it may not now.
    pub(crate) fn blocked(&mut self, address: IpAddr, now: Instant) -> Option<Duration> {
        self.forget(now);
        let wait = |times: &VecDeque<Instant>, limit: usize| {
            (times.len() >= limit)
                .then(|| times.front().map(|first| self.window.saturating_sub(now - *first)))
                .flatten()
        };
        let own = self.failures.get(&address).and_then(|times| wait(times, self.per_address));
        own.or_else(|| wait(&self.all, self.overall))
    }

    pub(crate) fn failed(&mut self, address: IpAddr, now: Instant) {
        self.forget(now);
        self.failures.entry(address).or_default().push_back(now);
        self.all.push_back(now);
    }

    pub(crate) fn succeeded(&mut self, address: IpAddr) {
        self.failures.remove(&address);
    }

    fn forget(&mut self, now: Instant) {
        let window = self.window;
        let old = |time: &Instant| now.saturating_duration_since(*time) >= window;
        while self.all.front().is_some_and(old) {
            self.all.pop_front();
        }
        self.failures.retain(|_, times| {
            while times.front().is_some_and(old) {
                times.pop_front();
            }
            !times.is_empty()
        });
    }
}

/// Whether a request's `Host` names this gateway. An IP address or `localhost` with
/// the gateway's port always does: DNS rebinding needs a domain name the attacker
/// controls, and such a name is accepted only when the user listed it.
pub(crate) fn host_allowed(host: &str, port: u16, names: &[String]) -> bool {
    let Some((name, host_port)) = split_host(host) else {
        return false;
    };
    if host_port.unwrap_or(80) != port {
        return false;
    }
    name.eq_ignore_ascii_case("localhost")
        || name.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().is_ok()
        || names.iter().any(|allowed| allowed.eq_ignore_ascii_case(name))
}

/// A browser's `Origin` must be the page the gateway served: the same host, so a
/// page of another site cannot open a WebSocket to it with the user's browser.
pub(crate) fn origin_allowed(origin: &str, host: &str) -> bool {
    let Some(authority) =
        origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"))
    else {
        return false;
    };
    authority.eq_ignore_ascii_case(host)
}

/// `name[:port]`, with an IPv6 address in brackets. None for something that is not a host.
fn split_host(host: &str) -> Option<(&str, Option<u16>)> {
    if host.is_empty() || host.contains(['/', '@', ' ']) {
        return None;
    }
    let (name, port) = if host.starts_with('[') {
        let end = host.find(']')?;
        let rest = &host[end + 1..];
        let port = match rest.strip_prefix(':') {
            Some(port) => Some(port.parse().ok()?),
            None if rest.is_empty() => None,
            None => return None,
        };
        (&host[..=end], port)
    } else {
        match host.rsplit_once(':') {
            Some((name, port)) => (name, Some(port.parse().ok()?)),
            None => (host, None),
        }
    };
    (!name.is_empty()).then_some((name, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_found_by_its_hash_only() {
        let token = new_token();
        assert_eq!(token.len(), 43);
        let hash = token_hash(&token);
        let other = token_hash(&new_token());
        let devices = [("a", other.as_str()), ("b", hash.as_str())];
        assert_eq!(find_device(&token, devices), Some("b".into()));
        assert_eq!(find_device("guess", devices), None);
        assert_eq!(find_device(&hash, devices), None, "the hash itself is no token");
    }

    #[test]
    fn too_many_failures_block_an_address_for_the_rest_of_the_window() {
        let start = Instant::now();
        let mut limiter = Limiter::new(Duration::from_secs(60), 3, 5);
        let one: IpAddr = "192.168.1.5".parse().unwrap();
        let two: IpAddr = "192.168.1.6".parse().unwrap();
        for _ in 0..3 {
            assert_eq!(limiter.blocked(one, start), None);
            limiter.failed(one, start);
        }
        assert_eq!(limiter.blocked(one, start), Some(Duration::from_secs(60)));
        assert_eq!(limiter.blocked(two, start), None);
        let later = start + Duration::from_secs(45);
        assert_eq!(limiter.blocked(one, later), Some(Duration::from_secs(15)));
        assert_eq!(limiter.blocked(one, start + Duration::from_secs(60)), None);
    }

    #[test]
    fn failures_from_many_addresses_block_everyone() {
        let now = Instant::now();
        let mut limiter = Limiter::new(Duration::from_secs(60), 3, 5);
        for last in 0..5u8 {
            limiter.failed(IpAddr::from([10, 0, 0, last]), now);
        }
        assert!(limiter.blocked(IpAddr::from([10, 0, 0, 99]), now).is_some());
    }

    #[test]
    fn success_clears_an_address() {
        let now = Instant::now();
        let mut limiter = Limiter::new(Duration::from_secs(60), 2, 50);
        let one: IpAddr = "10.0.0.1".parse().unwrap();
        limiter.failed(one, now);
        limiter.succeeded(one);
        limiter.failed(one, now);
        assert_eq!(limiter.blocked(one, now), None);
    }

    #[test]
    fn hosts_are_addresses_localhost_or_names_the_user_gave() {
        let names = vec!["pc.lan".to_owned()];
        assert!(host_allowed("192.168.1.10:7470", 7470, &names));
        assert!(host_allowed("[fe80::1]:7470", 7470, &names));
        assert!(host_allowed("localhost:7470", 7470, &names));
        assert!(host_allowed("PC.lan:7470", 7470, &names));
        assert!(!host_allowed("evil.example:7470", 7470, &names));
        assert!(!host_allowed("192.168.1.10:80", 7470, &names));
        assert!(!host_allowed("192.168.1.10", 7470, &names));
        assert!(host_allowed("192.168.1.10", 80, &names));
        assert!(!host_allowed("", 7470, &names));
        assert!(!host_allowed("user@192.168.1.10:7470", 7470, &names));
        assert!(!host_allowed("[fe80::1]x:7470", 7470, &names));
    }

    #[test]
    fn an_origin_must_be_the_same_host() {
        assert!(origin_allowed("http://192.168.1.10:7470", "192.168.1.10:7470"));
        assert!(origin_allowed("https://pc.lan", "pc.lan"));
        assert!(!origin_allowed("http://evil.example", "192.168.1.10:7470"));
        assert!(!origin_allowed("null", "192.168.1.10:7470"));
        assert!(!origin_allowed("http://192.168.1.10:7470.evil", "192.168.1.10:7470"));
    }
}
