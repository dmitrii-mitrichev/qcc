use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ids::ItemId;

/// What an item is. Bridges send full shapes; the assembler never invents content.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ItemShape {
    AgentMessage {
        text: String,
    },
    Reasoning {
        text: String,
    },
    Plan {
        text: String,
    },
    /// The agent's task list as it stands now, whole: a later one replaces it.
    Todos {
        todos: Vec<Todo>,
    },
    Command {
        command: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i32>,
    },
    FileChange {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diff: Option<String>,
    },
    FileRead {
        path: String,
        /// The first line read, counting from 1, when the read began past the start.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start_line: Option<u32>,
        /// How many lines the read asked for, when it was limited.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line_count: Option<u32>,
    },
    Search {
        query: String,
    },
    Tool {
        name: String,
        #[serde(default)]
        input: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        /// The MCP server the tool belongs to, for a tool of one: the bridge knows
        /// how its agent names them.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mcp_server: Option<String>,
        /// The skill the call puts to use, for a call that loads one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        skill: Option<String>,
        /// The sub-agent the call runs, for a call that starts one. Its steps are
        /// items whose `parent` is this call.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        subagent: Option<SubAgent>,
    },
    /// Plugin-defined item, `kind` is `"<plugin-id>/<name>"`.
    Extension {
        kind: String,
        #[serde(default)]
        payload: Value,
    },
}

impl ItemShape {
    pub fn text_mut(&mut self) -> Option<&mut String> {
        match self {
            Self::AgentMessage { text } | Self::Reasoning { text } | Self::Plan { text } => {
                Some(text)
            }
            _ => None,
        }
    }

    pub fn is_text(&self) -> bool {
        matches!(self, Self::AgentMessage { .. } | Self::Reasoning { .. } | Self::Plan { .. })
    }
}

/// A sub-agent started by a tool call, as the agent describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SubAgent {
    /// The short task it was given (`Find the config loader`).
    pub description: String,
    /// The kind of sub-agent, in the agent's words (`Explore`, `general-purpose`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// For one that runs in the background past its call: the id of the thread's
    /// wait that stands for it while it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<String>,
    /// What it spent, by its agent's count, once it is done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_uses: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

/// Where one entry of the agent's task list stands. Bridges map their agent's own
/// statuses onto these three.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum TodoStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct Todo {
    pub text: String,
    pub status: TodoStatus,
    /// How the entry reads while it is in progress (`Running the tests`), when the
    /// agent says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_form: Option<String>,
}

impl Todo {
    pub fn doing(&self) -> &str {
        self.active_form.as_deref().filter(|form| !form.trim().is_empty()).unwrap_or(&self.text)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ItemStatus {
    Pending,
    Completed,
    Failed,
    /// The user refused the approval the item was waiting for.
    Declined,
    /// Settled by the core because its turn or session went away.
    Interrupted,
}

impl ItemStatus {
    pub fn is_terminal(self) -> bool {
        self != Self::Pending
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct Item {
    pub id: ItemId,
    pub status: ItemStatus,
    /// The call whose sub-agent took this step. Such an item belongs to the turn of
    /// its parent, and may still run after that turn ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<ItemId>,
    #[serde(flatten)]
    pub shape: ItemShape,
}
