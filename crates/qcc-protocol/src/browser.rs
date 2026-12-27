//! The pages a thread has open in the desktop app's browser, driven by its agent.
//!
//! The daemon has no browser: it passes a [`BrowserRun`] on to the app that called
//! [`BrowserHost`], as a [`BROWSER_REQUEST`] with a number, and the app answers that
//! number with [`BrowserAnswer`] on the same connection.

use qcc_domain::ThreadId;
use serde::{Deserialize, Serialize};

use crate::Method;
use crate::methods::Empty;

/// How long a command may take unless the caller says otherwise. Agents give a shell
/// command two minutes, so theirs ends first with words of ours.
pub const BROWSER_TIMEOUT_MS: u64 = 100_000;
/// The longest a caller may ask for.
pub const BROWSER_TIMEOUT_MAX_MS: u64 = 600_000;

method!(
    /// This connection is the desktop app and answers browser commands from now on.
    /// The latest one is asked; when it leaves, the one before it is again. Refused to
    /// remote devices: the pages live in the app on this computer.
    BrowserHost, "browser.host", Empty => Empty
);

method!(
    /// Run a command on one of a thread's pages and wait for the outcome. Fails at once when no
    /// app is open.
    BrowserRun, "browser.run", BrowserRunParams => BrowserReport
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserRunParams {
    pub thread_id: ThreadId,
    pub command: BrowserCommand,
    /// Absent: [`BROWSER_TIMEOUT_MS`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
}

method!(
    /// The app's answer to a [`BROWSER_REQUEST`]. Only the connection the request went
    /// to may give it.
    BrowserAnswer, "browser.answer", BrowserAnswerParams => Empty
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserAnswerParams {
    pub request: u64,
    pub outcome: BrowserOutcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum BrowserOutcome {
    Done {
        report: Box<BrowserReport>,
        /// The picture taken, a PNG in base64. The daemon keeps it with the thread's
        /// attachments and names the file in [`BrowserReport::picture`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        picture: Option<BrowserPictureData>,
    },
    Failed {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserPictureData {
    pub data: String,
    /// In pixels of the picture.
    pub width: u32,
    pub height: u32,
}

/// What an agent does with the thread's pages. All but `Tabs`, `Use` and `Close` are about
/// the tab the agent is on. `element` is a ref from the latest snapshot of it (`e12`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum BrowserCommand {
    Status,
    Open {
        address: String,
        /// In a tab of its own, whatever the agent has open already.
        #[serde(default)]
        new: bool,
    },
    /// List the thread's tabs.
    Tabs,
    /// Go on in this tab from here.
    Use {
        tab: String,
    },
    /// Close a tab the agent has opened itself. Absent: the one it is on.
    Close {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    Snapshot {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<String>,
    },
    Screenshot {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<String>,
    },
    Click {
        element: String,
        #[serde(default)]
        button: BrowserButton,
        #[serde(default)]
        double: bool,
        /// Answer yes to a dialog the click opens instead of dismissing it.
        #[serde(default)]
        accept: bool,
    },
    Hover {
        element: String,
    },
    Type {
        element: String,
        text: String,
        /// Keep what the field holds and add to its end.
        #[serde(default)]
        append: bool,
        /// Press Enter afterwards.
        #[serde(default)]
        submit: bool,
    },
    Press {
        /// `Enter`, `Escape`, `ArrowDown`, `a`, `Control+K`.
        key: String,
        /// Focus this element first.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<String>,
        #[serde(default)]
        accept: bool,
    },
    Select {
        element: String,
        /// The option's text or value.
        option: String,
    },
    Scroll {
        /// Bring this element into view, or with a direction scroll what is under it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction: Option<BrowserDirection>,
        /// Page pixels. Absent: most of the visible page.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        amount: Option<u32>,
    },
    Wait {
        until: BrowserWait,
    },
    Console,
    Eval {
        code: String,
    },
    Reload {
        /// Past the cache.
        #[serde(default)]
        hard: bool,
    },
    Back,
    Forward,
    Size {
        size: BrowserSize,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BrowserButton {
    #[default]
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BrowserDirection {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "for", rename_all = "snake_case")]
pub enum BrowserWait {
    /// The page has finished loading.
    Load,
    /// The page shows this text.
    Text { text: String },
    /// The page no longer shows this text.
    Gone { text: String },
    /// Something visible matches this CSS selector.
    Selector { selector: String },
}

/// The sizes of the browser's own menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BrowserSize {
    /// As wide as the panel it stands in.
    Fit,
    Desktop,
    Tablet,
    Phone,
}

/// The outcome of a command. What a page itself says is only ever in `page`,
/// `element`, `content` and the `address` and `title` of `tabs`: text of a website, which may be written to mislead an
/// agent, and never words of qcc.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserReport {
    /// What happened, in qcc's words.
    pub message: String,
    /// The tab it is about. Absent when the thread has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<BrowserTabRef>,
    /// The page as the command left it. Absent when the thread has none open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<BrowserPage>,
    /// The element acted on, as the page names it: `button "New invoice"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    /// A snapshot, the console or the result of an eval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<BrowserPicture>,
    /// The answer to [`BrowserCommand::Tabs`], in the order the user sees.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tabs: Vec<BrowserTab>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserTabRef {
    /// Short, and never given to another tab of the thread.
    pub id: String,
    /// How many tabs the thread has.
    pub of: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserTab {
    pub id: String,
    /// What there is to say of it, in qcc's words: `yours`, `opened by you`.
    pub notes: Vec<String>,
    /// Absent for a site the agent has not been allowed, and for an empty tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserPage {
    pub address: String,
    pub title: String,
    pub loading: bool,
    /// Of the page's viewport, in its own pixels.
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserPicture {
    /// The PNG file, kept as long as the thread's attachments.
    pub path: String,
    pub width: u32,
    pub height: u32,
}

/// Notification to the connection of [`BrowserHost`]: run this and answer its number.
pub const BROWSER_REQUEST: &str = "browser.request";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserRequestNotification {
    pub request: u64,
    pub thread_id: ThreadId,
    pub command: BrowserCommand,
    /// How long the daemon waits for the answer.
    pub timeout_ms: u64,
    /// The thread's agent is in a turn, whose end [`BROWSER_DONE`] will tell. A command
    /// from elsewhere has no such end.
    pub in_turn: bool,
}

/// Notification to the host: nobody waits for this request any more.
pub const BROWSER_CANCELLED: &str = "browser.cancelled";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserCancelledNotification {
    pub request: u64,
}

/// Notification to the host: the turn in which the thread's agent used its page is over.
pub const BROWSER_DONE: &str = "browser.done";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BrowserDoneNotification {
    pub thread_id: ThreadId,
}
