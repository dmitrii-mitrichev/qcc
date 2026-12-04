//! Requests made of the user mid-turn: a provider's approvals and questions, and
//! the core's own request for a secret.

use serde::{Deserialize, Serialize};

use crate::secret::SecretScope;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum OptionKind {
    Allow,
    Deny,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct InteractionOption {
    pub id: String,
    pub label: String,
    pub kind: OptionKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum InteractionRequest {
    Approval {
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        options: Vec<InteractionOption>,
    },
    Question {
        question: String,
        #[serde(default)]
        options: Vec<InteractionOption>,
        #[serde(default)]
        allow_text: bool,
    },
    /// An agent asked for a secret (`qcc secret ask`). The core makes this request,
    /// not a provider; the value goes straight to the secret store, and the
    /// resolution only says [`crate::SECRET_STORED`] or [`crate::SECRET_DECLINED`].
    Secret {
        name: String,
        /// The agent's words: what the secret is for and where to get it.
        prompt: String,
        scope: SecretScope,
    },
}

impl InteractionRequest {
    /// One line that says what is asked.
    pub fn summary(&self) -> String {
        match self {
            Self::Approval { title, .. } => title.clone(),
            Self::Question { question, .. } => question.clone(),
            Self::Secret { name, .. } => format!("The agent asks for the secret {name}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum InteractionResolution {
    Selected {
        option_id: String,
    },
    Text {
        text: String,
    },
    /// Nobody answered: the turn settled or the session went away first.
    Cancelled,
}
