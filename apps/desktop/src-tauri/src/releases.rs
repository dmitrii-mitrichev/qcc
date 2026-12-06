//! The latest release of qcc, for the window to offer an update. Asked from here rather than
//! from the webview so that the webview's CSP keeps it off the network.

use std::time::Duration;

use serde_json::Value;

const LATEST_RELEASE: &str = "https://api.github.com/repos/quantk/qcc/releases/latest";
const TIMEOUT: Duration = Duration::from_secs(20);
/// A release's notes are in the answer; they are not meant to be large.
const MAX_BODY_BYTES: u64 = 1 << 20;

/// GitHub's answer as it came; the window reads what it needs and judges it.
pub fn latest() -> Result<Value, String> {
    use ureq::tls::{RootCerts, TlsConfig};
    let tls = TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .tls_config(tls)
        .timeout_global(Some(TIMEOUT))
        // GitHub's API refuses requests without one.
        .user_agent(concat!("qcc-desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let mut response = agent
        .get(LATEST_RELEASE)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .call()
        .map_err(|error| error.to_string())?;
    let body = response
        .body_mut()
        .with_config()
        .limit(MAX_BODY_BYTES)
        .read_to_string()
        .map_err(|error| error.to_string())?;
    serde_json::from_str(&body).map_err(|error| error.to_string())
}
