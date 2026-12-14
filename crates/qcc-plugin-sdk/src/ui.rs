//! Builders for the UI nodes a view is made of.
//!
//! ```ignore
//! use qcc_plugin_sdk::ui::*;
//!
//! let tree = stack([
//!     heading("Deploys"),
//!     key_values([("Last", "2 hours ago"), ("Status", "ok")]),
//!     button("Deploy now", "deploy").primary(),
//! ]);
//! Ok(tree.to_json())
//! ```
//!
//! The set is fixed on purpose: the app decides how each node looks, so every
//! plugin's view reads like the rest of the app and none can run code in it.

use serde_json::{Map, Value, json};

#[derive(Debug, Clone, PartialEq)]
pub struct Node(Map<String, Value>);

/// How a node is coloured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Muted,
    Success,
    Warning,
    Danger,
}

impl Tone {
    fn as_str(self) -> &'static str {
        match self {
            Self::Muted => "muted",
            Self::Success => "success",
            Self::Warning => "warning",
            Self::Danger => "danger",
        }
    }
}

impl Node {
    fn new(kind: &str, fields: Value) -> Self {
        let mut map = Map::new();
        map.insert("type".into(), kind.into());
        if let Value::Object(fields) = fields {
            map.extend(fields);
        }
        Self(map)
    }

    fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.0.insert(key.into(), value.into());
        self
    }

    /// Colour a `text` or a `badge`.
    pub fn tone(self, tone: Tone) -> Self {
        self.with("tone", tone.as_str())
    }

    /// Make a `button` the main action of its view.
    pub fn primary(self) -> Self {
        self.with("style", "primary")
    }

    /// Mark a `button` as destructive.
    pub fn danger(self) -> Self {
        self.with("style", "danger")
    }

    /// What a `button` sends along with its action; the text an `input` starts with
    /// (and keeps once submitted).
    pub fn value(self, value: impl Into<String>) -> Self {
        self.with("value", value.into())
    }

    /// Make a `button` quiet: for actions beside the main one.
    pub fn ghost(self) -> Self {
        self.with("style", "ghost")
    }

    /// Make the rows of a `table` open something: a click on row `n` sends
    /// `action` with `values[n]`.
    pub fn on_row(
        self,
        action: impl Into<String>,
        values: impl IntoIterator<Item = String>,
    ) -> Self {
        let values: Vec<String> = values.into_iter().collect();
        self.with("action", action.into()).with("values", values)
    }

    /// Mark the row of a `table`, or the `item` of a `list`, whose value is `value`
    /// as the one shown.
    pub fn selected(self, value: impl Into<String>) -> Self {
        self.with("selected", value.into())
    }

    /// Let a form `field` take several lines.
    pub fn multiline(self) -> Self {
        self.with("multiline", true)
    }

    /// A hint shown in an empty form `field`.
    pub fn placeholder(self, placeholder: impl Into<String>) -> Self {
        self.with("placeholder", placeholder.into())
    }

    /// An icon before a `text`, `badge`, `button`, `item`, `group` or `event`: the
    /// kebab-case name of one of the lucide icons the app bundles (the plugin guide
    /// lists them). An unknown name draws no icon.
    pub fn icon(self, name: impl Into<String>) -> Self {
        self.with("icon", name.into())
    }

    /// A second, quieter line of a `heading`, an `item` or a `switch`.
    pub fn description(self, text: impl Into<String>) -> Self {
        self.with("description", text.into())
    }

    /// Small nodes beside the title of an `item` or an `event`: badges, mostly.
    pub fn meta(self, nodes: impl IntoIterator<Item = Node>) -> Self {
        self.with("meta", children(nodes))
    }

    /// Text at the right end of an `item` or an `event`.
    pub fn trailing(self, text: impl Into<String>) -> Self {
        self.with("trailing", text.into())
    }

    /// When an `item` or an `event` happened, in milliseconds since the Unix epoch.
    /// The app shows it in the user's time zone: an item's day at its right end
    /// (unless it has `trailing`), an event's time of day, under a heading for its
    /// day in a `timeline`.
    pub fn at(self, ms: u64) -> Self {
        self.with("at", ms)
    }

    /// Make an `item` or an `event` recede: something no longer in force.
    pub fn dimmed(self) -> Self {
        self.with("dimmed", true)
    }

    /// Make an `item` open something: a click sends `action` with `value`.
    pub fn on_click(self, action: impl Into<String>, value: impl Into<String>) -> Self {
        self.with("action", action.into()).with("value", value.into())
    }

    /// How many a `group` holds, beside its title.
    pub fn count(self, count: impl Into<String>) -> Self {
        self.with("count", count.into())
    }

    /// Start a `group` folded; the user unfolds it.
    pub fn collapsed(self) -> Self {
        self.with("collapsed", true)
    }

    /// Draw a `link` to a thread as the app's thread chip: the thread's status and
    /// title. A thread the app does not know is drawn as the plain link.
    pub fn chip(self) -> Self {
        self.with("chip", true)
    }

    /// Make an `input` a search field: no button, submitted with Enter, and a clear
    /// button that sends the action with an empty value.
    pub fn search(self) -> Self {
        self.with("search", true)
    }

    /// Text in a `divider`, over the detail of a `split`, or before a `time`.
    pub fn label(self, text: impl Into<String>) -> Self {
        self.with("label", text.into())
    }

    /// What an `event` keeps folded under "Details": ids and the like.
    pub fn details(self, nodes: impl IntoIterator<Item = Node>) -> Self {
        self.with("details", children(nodes))
    }

    /// Buttons at the right end of an `event`'s last line.
    pub fn actions(self, nodes: impl IntoIterator<Item = Node>) -> Self {
        self.with("actions", children(nodes))
    }

    /// Give the root of a view the room of a screen rather than a column of
    /// reading width: for a screen with a list beside its detail. Every state of
    /// the view should set it alike, or the view changes width as it changes.
    pub fn wide(self) -> Self {
        self.with("wide", true)
    }

    /// Show only the icon of a `button` on a narrow screen; its label becomes the
    /// button's name for screen readers and its tooltip.
    pub fn compact(self) -> Self {
        self.with("compact", true)
    }

    /// The mark of an agent before an `item`, by its provider id, as the app draws
    /// it elsewhere.
    pub fn agent(self, provider: impl Into<String>) -> Self {
        self.with("agent", provider.into())
    }

    pub fn to_value(&self) -> Value {
        Value::Object(self.0.clone())
    }

    /// The tree as the JSON a `Ui` method answers with.
    pub fn to_json(&self) -> String {
        self.to_value().to_string()
    }
}

fn children(nodes: impl IntoIterator<Item = Node>) -> Value {
    Value::Array(nodes.into_iter().map(|node| Value::Object(node.0)).collect())
}

/// Nodes one under another.
pub fn stack(nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("stack", json!({ "children": children(nodes) }))
}

/// Nodes side by side, wrapping when they do not fit.
pub fn row(nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("row", json!({ "children": children(nodes) }))
}

pub fn heading(text: impl Into<String>) -> Node {
    Node::new("heading", json!({ "text": text.into() }))
}

pub fn text(text: impl Into<String>) -> Node {
    Node::new("text", json!({ "text": text.into() }))
}

pub fn markdown(text: impl Into<String>) -> Node {
    Node::new("markdown", json!({ "text": text.into() }))
}

/// Preformatted text.
pub fn code(text: impl Into<String>) -> Node {
    Node::new("code", json!({ "text": text.into() }))
}

pub fn badge(text: impl Into<String>) -> Node {
    Node::new("badge", json!({ "text": text.into() }))
}

pub fn divider() -> Node {
    Node::new("divider", json!({}))
}

pub fn key_values<K: Into<String>, V: Into<String>>(
    items: impl IntoIterator<Item = (K, V)>,
) -> Node {
    let items: Vec<Value> = items
        .into_iter()
        .map(|(key, value)| json!({ "key": key.into(), "value": value.into() }))
        .collect();
    Node::new("keyValues", json!({ "items": items }))
}

pub fn table<C: Into<String>, R: IntoIterator<Item = String>>(
    columns: impl IntoIterator<Item = C>,
    rows: impl IntoIterator<Item = R>,
) -> Node {
    let columns: Vec<String> = columns.into_iter().map(Into::into).collect();
    let rows: Vec<Vec<String>> = rows.into_iter().map(|row| row.into_iter().collect()).collect();
    Node::new("table", json!({ "columns": columns, "rows": rows }))
}

/// Sends `action` to the plugin when pressed.
pub fn button(label: impl Into<String>, action: impl Into<String>) -> Node {
    Node::new("button", json!({ "label": label.into(), "action": action.into() }))
}

/// A line of text the user submits: `action` arrives with what was typed.
pub fn input(
    placeholder: impl Into<String>,
    submit: impl Into<String>,
    action: impl Into<String>,
) -> Node {
    Node::new(
        "input",
        json!({ "placeholder": placeholder.into(), "submit": submit.into(), "action": action.into() }),
    )
}

/// A choice among `options`, each `(value, label)`: `action` arrives with the
/// value the user picks.
pub fn select<V: Into<String>, L: Into<String>>(
    label: impl Into<String>,
    options: impl IntoIterator<Item = (V, L)>,
    selected: impl Into<String>,
    action: impl Into<String>,
) -> Node {
    let options: Vec<Value> = options
        .into_iter()
        .map(|(value, label)| json!({ "value": value.into(), "label": label.into() }))
        .collect();
    Node::new(
        "select",
        json!({
            "label": label.into(),
            "options": options,
            "value": selected.into(),
            "action": action.into(),
        }),
    )
}

/// Text that opens a place in the app when clicked: a thread, or with `path` (and
/// `line`) that file of the thread's changes. The app decides how it opens it; a
/// plugin cannot point anywhere else.
pub fn link(
    label: impl Into<String>,
    thread: impl Into<String>,
    path: Option<&str>,
    line: Option<u32>,
) -> Node {
    let mut node = Node::new("link", json!({ "label": label.into(), "thread": thread.into() }));
    if let Some(path) = path {
        node = node.with("path", path);
    }
    if let Some(line) = line {
        node = node.with("line", line);
    }
    node
}

/// A button that opens the plugin's own settings in the app, for a problem the
/// user fixes there.
pub fn settings(label: impl Into<String>) -> Node {
    Node::new("settings", json!({ "label": label.into() }))
}

/// A row of tabs, `(value, label)`, one of them `selected`: `action` arrives with
/// the value of the tab the user picks.
pub fn tabs<V: Into<String>, L: Into<String>>(
    options: impl IntoIterator<Item = (V, L)>,
    selected: impl Into<String>,
    action: impl Into<String>,
) -> Node {
    let options: Vec<Value> = options
        .into_iter()
        .map(|(value, label)| json!({ "value": value.into(), "label": label.into() }))
        .collect();
    Node::new(
        "tabs",
        json!({ "options": options, "value": selected.into(), "action": action.into() }),
    )
}

/// Fields the user fills in and submits at once. `action` arrives with a JSON
/// object of the `field`s inside, by name, with their text. `id` tells one form
/// from another: a form with a new id starts again from its fields' values.
pub fn form(
    id: impl Into<String>,
    submit: impl Into<String>,
    action: impl Into<String>,
    nodes: impl IntoIterator<Item = Node>,
) -> Node {
    Node::new(
        "form",
        json!({
            "id": id.into(),
            "submit": submit.into(),
            "action": action.into(),
            "children": children(nodes),
        }),
    )
}

/// A text field of a `form`, starting with `value`. Outside a form it is not drawn.
pub fn field(name: impl Into<String>, label: impl Into<String>, value: impl Into<String>) -> Node {
    Node::new("field", json!({ "name": name.into(), "label": label.into(), "value": value.into() }))
}

/// A field of a `form` that is a choice among `options`, `(value, label)`.
pub fn choice_field<V: Into<String>, L: Into<String>>(
    name: impl Into<String>,
    label: impl Into<String>,
    options: impl IntoIterator<Item = (V, L)>,
    value: impl Into<String>,
) -> Node {
    let options: Vec<Value> = options
        .into_iter()
        .map(|(value, label)| json!({ "value": value.into(), "label": label.into() }))
        .collect();
    field(name, label, value).with("options", options)
}

/// An on/off switch: `action` arrives with `"true"` or `"false"`, what it is now.
pub fn switch(label: impl Into<String>, on: bool, action: impl Into<String>) -> Node {
    Node::new("switch", json!({ "label": label.into(), "checked": on, "action": action.into() }))
}

/// Nodes one under another in a column of reading width, at the left of a `wide`
/// view: the content of a page that has no list beside a detail, lined up with
/// the list of one that has.
pub fn column(nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("column", json!({ "children": children(nodes) }))
}

/// A part of a view under a title that the user folds and unfolds: `.icon()`,
/// `.count()`, `.collapsed()`.
pub fn group(title: impl Into<String>, nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("group", json!({ "title": title.into(), "children": children(nodes) }))
}

/// Rows of `item`s, one under another; `.selected(value)` marks the item with
/// that value as the one shown.
pub fn list(items: impl IntoIterator<Item = Node>) -> Node {
    Node::new("list", json!({ "children": children(items) }))
}

/// A row of a `list`: a title with `.description()`, `.meta()` badges,
/// `.trailing()` text or an `.at()` date, `.icon()` or `.agent()`, `.dimmed()`, and
/// `.on_click(action, value)` to open something.
pub fn item(title: impl Into<String>) -> Node {
    Node::new("item", json!({ "title": title.into() }))
}

/// A list and the detail of what is picked in it, side by side. On a narrow
/// screen (a phone, a thin panel) the detail takes the whole view while it is
/// open. The detail has a close button, a back arrow on a narrow screen, that
/// sends `close`; `.label()` names what the detail shows.
pub fn split(master: Node, detail: Option<Node>, close: impl Into<String>) -> Node {
    let mut node = Node::new("split", json!({ "master": master.0, "close": close.into() }));
    if let Some(detail) = detail {
        node = node.with("detail", Value::Object(detail.0));
    }
    node
}

/// Text as it was and as it is now, the lines that changed marked.
pub fn diff(before: impl Into<String>, after: impl Into<String>) -> Node {
    Node::new("diff", json!({ "before": before.into(), "after": after.into() }))
}

/// Nodes folded under `summary` until the user unfolds them.
pub fn details(summary: impl Into<String>, nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("details", json!({ "summary": summary.into(), "children": children(nodes) }))
}

/// `event`s in the order given, newest first as a rule, under a heading for each
/// day of their `.at()`.
pub fn timeline(events: impl IntoIterator<Item = Node>) -> Node {
    Node::new("timeline", json!({ "children": children(events) }))
}

/// One thing that happened, in a `timeline`: `label` says what (coloured by
/// `.tone()`), with `.icon()`, `.meta()` badges, `.at()` time, `nodes` as its
/// content, `.details()` folded and `.actions()` at the right; `.dimmed()` for
/// one taken back.
pub fn event(label: impl Into<String>, nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("event", json!({ "label": label.into(), "children": children(nodes) }))
}

/// Nodes in a box of their own.
pub fn card(nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("card", json!({ "children": children(nodes) }))
}

/// Nodes under a small title, for parts of a settings page or a preview.
pub fn section(title: impl Into<String>, nodes: impl IntoIterator<Item = Node>) -> Node {
    Node::new("section", json!({ "title": title.into(), "children": children(nodes) }))
}

/// Room that pushes the nodes after it in a `row` to its right end.
pub fn spacer() -> Node {
    Node::new("spacer", json!({}))
}

/// A state, with a dot of its `.tone()`: "Active", "Failed".
pub fn status(text: impl Into<String>) -> Node {
    Node::new("status", json!({ "text": text.into() }))
}

/// A moment, in milliseconds since the Unix epoch, shown in the user's time zone
/// as a day ("today", "Dec 11"); after `.label()` if one is given.
pub fn time(ms: u64) -> Node {
    Node::new("time", json!({ "at": ms }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tree_serializes_to_tagged_objects() {
        let tree = stack([
            heading("Title"),
            row([badge("ok").tone(Tone::Success), button("Go", "go").primary().value("1")]),
            key_values([("a", "b")]),
            table(["x"], [vec!["1".to_owned()]]),
            input("note", "Save", "save"),
            select("Agent", [("codex", "Codex")], "codex", "agent"),
            switch("On", true, "on"),
            link("a.rs:3", "thr_1", Some("a.rs"), Some(3)),
            tabs([("a", "A")], "a", "tab"),
            form("f1", "Save", "save", [field("title", "Title", "x").multiline()]),
            table(["x"], [vec!["1".to_owned()]]).on_row("open", ["id1".to_owned()]).selected("id1"),
        ]);
        assert_eq!(
            tree.to_value(),
            json!({
                "type": "stack",
                "children": [
                    { "type": "heading", "text": "Title" },
                    { "type": "row", "children": [
                        { "type": "badge", "text": "ok", "tone": "success" },
                        { "type": "button", "label": "Go", "action": "go", "style": "primary", "value": "1" },
                    ]},
                    { "type": "keyValues", "items": [{ "key": "a", "value": "b" }] },
                    { "type": "table", "columns": ["x"], "rows": [["1"]] },
                    { "type": "input", "placeholder": "note", "submit": "Save", "action": "save" },
                    { "type": "select", "label": "Agent", "value": "codex", "action": "agent",
                      "options": [{ "value": "codex", "label": "Codex" }] },
                    { "type": "switch", "label": "On", "checked": true, "action": "on" },
                    { "type": "link", "label": "a.rs:3", "thread": "thr_1", "path": "a.rs", "line": 3 },
                    { "type": "tabs", "options": [{ "value": "a", "label": "A" }], "value": "a",
                      "action": "tab" },
                    { "type": "form", "id": "f1", "submit": "Save", "action": "save", "children": [
                        { "type": "field", "name": "title", "label": "Title", "value": "x",
                          "multiline": true },
                    ]},
                    { "type": "table", "columns": ["x"], "rows": [["1"]], "action": "open",
                      "values": ["id1"], "selected": "id1" },
                ],
            })
        );
    }

    #[test]
    fn lists_splits_and_timelines_serialize_to_tagged_objects() {
        let row = item("Port 8080")
            .description("from the README")
            .meta([badge("fact")])
            .icon("folder")
            .at(1_000)
            .dimmed()
            .on_click("open", "m1");
        let tree = split(
            stack([
                input("Search", "Search", "search").search(),
                group("qcc", [list([row]).selected("m1")]).icon("folder").count("1").collapsed(),
            ]),
            Some(card([diff("a", "b"), link("Saved by", "thr_1", None, None).chip()])),
            "close",
        )
        .label("Memory entry");
        assert_eq!(
            tree.to_value(),
            json!({
                "type": "split",
                "close": "close",
                "label": "Memory entry",
                "master": { "type": "stack", "children": [
                    { "type": "input", "placeholder": "Search", "submit": "Search",
                      "action": "search", "search": true },
                    { "type": "group", "title": "qcc", "icon": "folder", "count": "1",
                      "collapsed": true, "children": [
                        { "type": "list", "selected": "m1", "children": [
                            { "type": "item", "title": "Port 8080", "description": "from the README",
                              "meta": [{ "type": "badge", "text": "fact" }], "icon": "folder",
                              "at": 1000, "dimmed": true, "action": "open", "value": "m1" },
                        ]},
                    ]},
                ]},
                "detail": { "type": "card", "children": [
                    { "type": "diff", "before": "a", "after": "b" },
                    { "type": "link", "label": "Saved by", "thread": "thr_1", "chip": true },
                ]},
            })
        );
        assert!(split(text("list"), None, "close").to_value().get("detail").is_none());

        let tree = timeline([event("Saved", [text("Port 8080")])
            .icon("plus")
            .tone(Tone::Success)
            .meta([badge("qcc")])
            .at(2_000)
            .details([text("ev_1")])
            .actions([button("Undo", "undo").value("1").ghost()])]);
        assert_eq!(
            tree.to_value(),
            json!({ "type": "timeline", "children": [
                { "type": "event", "label": "Saved", "icon": "plus", "tone": "success",
                  "meta": [{ "type": "badge", "text": "qcc" }], "at": 2000,
                  "children": [{ "type": "text", "text": "Port 8080" }],
                  "details": [{ "type": "text", "text": "ev_1" }],
                  "actions": [{ "type": "button", "label": "Undo", "action": "undo",
                                "value": "1", "style": "ghost" }] },
            ]})
        );
        assert_eq!(
            row_with_spacer().to_value(),
            json!({ "type": "row", "children": [
                { "type": "status", "text": "Active", "tone": "success" },
                { "type": "spacer" },
                { "type": "time", "at": 5, "label": "Last updated" },
                { "type": "section", "title": "Data", "children": [
                    { "type": "details", "summary": "More", "children": [] },
                    { "type": "divider", "label": "Today" },
                    { "type": "switch", "label": "On", "checked": false, "action": "on",
                      "description": "Turns it on" },
                ]},
            ]})
        );
    }

    #[test]
    fn widths_serialize_to_flags() {
        assert_eq!(
            stack([
                heading("Memory").description("Shared"),
                column([button("Add", "add").compact()])
            ])
            .wide()
            .to_value(),
            json!({ "type": "stack", "wide": true, "children": [
                { "type": "heading", "text": "Memory", "description": "Shared" },
                { "type": "column", "children": [
                    { "type": "button", "label": "Add", "action": "add", "compact": true },
                ]},
            ]})
        );
    }

    fn row_with_spacer() -> Node {
        row([
            status("Active").tone(Tone::Success),
            spacer(),
            time(5).label("Last updated"),
            section(
                "Data",
                [
                    details("More", []),
                    divider().label("Today"),
                    switch("On", false, "on").description("Turns it on"),
                ],
            ),
        ])
    }
}
