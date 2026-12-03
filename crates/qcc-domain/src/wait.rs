//! What an agent waits on in the background: a command or a sub-agent it left
//! running, a monitor, a timer it set to wake itself. While one is pending the agent
//! may have nothing to do now and still come back on its own, so a thread that looks
//! idle is not necessarily done.

use serde::{Deserialize, Serialize};

/// What sort of thing the agent waits on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum WaitKind {
    /// A shell command left running in the background.
    Command,
    /// A watch on a command's output or a condition; the agent hears of each event.
    Monitor,
    /// A sub-agent working in the background.
    Agent,
    /// The agent wakes itself up at a set time.
    Timer,
    /// A prompt the agent scheduled to run on its own, once or over and over.
    Schedule,
    /// Background work of a kind the agent did not say more about.
    Other,
}

/// One thing the agent waits on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct AgentWait {
    /// Stable within the session: the agent's own id of the task or job.
    pub id: String,
    pub kind: WaitKind,
    /// What it is, in the agent's words: the command's description, the prompt a
    /// timer brings back.
    pub label: String,
    /// When it fires (a timer, the next run of a schedule) or gives up at the latest
    /// (a monitor), in milliseconds since the Unix epoch. Absent: no set time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
    /// How often it fires, in the agent's words (`Every minute`), for a recurring one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every: Option<String>,
}

/// One wait as a bridge reports it. Some agents say when a wait fires, others only
/// how long from now; the core turns the second into the first when it first hears
/// of the wait.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct WaitReport {
    pub id: String,
    pub kind: WaitKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
    /// How long after it was first reported it fires or gives up, for an agent that
    /// says only that. Ignored when `at` is given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every: Option<String>,
}

impl WaitReport {
    /// The wait it reports, `now` being when it is reported and `known` the waits
    /// reported before: a wait already known keeps the time it was given then.
    pub fn resolve(self, known: &[AgentWait], now: u64) -> AgentWait {
        let at = self.at.or_else(|| {
            let after = self.after_ms?;
            let before = known.iter().find(|wait| wait.id == self.id && wait.kind == self.kind);
            Some(before.and_then(|wait| wait.at).unwrap_or(now.saturating_add(after)))
        });
        AgentWait { id: self.id, kind: self.kind, label: self.label, at, every: self.every }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(after_ms: Option<u64>, at: Option<u64>) -> WaitReport {
        WaitReport {
            id: "m1".into(),
            kind: WaitKind::Monitor,
            label: "ready.txt appears".into(),
            at,
            after_ms,
            every: None,
        }
    }

    #[test]
    fn a_wait_given_as_a_delay_keeps_the_time_it_was_first_given() {
        let first = report(Some(300_000), None).resolve(&[], 1_000);
        assert_eq!(first.at, Some(301_000));
        // Reported again later, the monitor still gives up when it first said.
        let again = report(Some(300_000), None).resolve(std::slice::from_ref(&first), 50_000);
        assert_eq!(again.at, Some(301_000));
        // A time the agent names wins.
        assert_eq!(report(Some(300_000), Some(7)).resolve(&[first], 50_000).at, Some(7));
        assert_eq!(report(None, None).resolve(&[], 1_000).at, None);
    }
}
