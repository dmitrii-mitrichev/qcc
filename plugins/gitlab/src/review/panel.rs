//! The review as a panel.

use qcc_forge::panel::{escape, is_web_url};
use qcc_plugin_sdk::ui::{self, Node, Tone};

use super::api::{Discussion, File, Mr};
use super::diff;
use super::draft::{Draft, Kind};
use super::{ACTION, Session, Tab};

/// Rows of a diff drawn before it is cut.
const MAX_ROWS: usize = 400;
const MAX_NOTE_SHOWN: usize = 1_500;

fn act(name: &str) -> String {
    format!("{ACTION}{name}")
}

/// What a confirmation button carries: the drafts it is for.
pub fn fingerprint(ids: &[u32]) -> String {
    ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

pub fn render(thread: &str, session: &Session, local: bool) -> Node {
    let mut nodes = vec![header(session)];
    if let Some((tone, text)) = &session.notice {
        nodes.push(ui::text(text).tone(*tone));
    }
    if let Some(error) = &session.error {
        nodes.push(ui::text(error).tone(Tone::Warning));
        if error.contains("token") || error.contains("secret") || error.contains("settings") {
            nodes.push(ui::settings("Open GitLab settings"));
        }
    }
    if session.can_write == Some(false) {
        nodes.push(
            ui::text(
                "This token has only the read_api scope: you can read the merge request and \
                 write drafts, but GitLab will refuse to post them. Make a token with the api \
                 scope and store it under the same secret.",
            )
            .tone(Tone::Warning),
        );
    }
    if let (Some(mr), Some(_)) = (&session.mr, &session.files) {
        nodes.push(tabs(session));
        nodes.push(match session.tab {
            Tab::Files => files_tab(thread, session, mr, local),
            Tab::Discussions => discussions_tab(thread, session, mr, local),
            Tab::Drafts => drafts_tab(session),
        });
    } else if session.error.is_none() {
        nodes.push(ui::text("Loading the merge request…").tone(Tone::Muted));
    }
    let mut footer = vec![ui::button("Refresh", act("refresh")).ghost()];
    footer.push(
        ui::text(if session.loading() {
            "updating…".to_owned()
        } else {
            session.age().map_or(String::new(), |age| format!("updated {} s ago", age.as_secs()))
        })
        .tone(Tone::Muted),
    );
    nodes.push(ui::row(footer));
    ui::stack(nodes)
}

fn header(session: &Session) -> Node {
    let back = ui::button("← Merge requests", act("close")).ghost();
    let title = match &session.mr {
        Some(mr) => {
            let label = format!("!{} {}", mr.iid, mr.title);
            let link = if is_web_url(&mr.web_url) {
                format!("[{}](<{}>)", escape(&label), mr.web_url)
            } else {
                escape(&label)
            };
            let branches = format!("{} → {}", escape(&mr.source_branch), escape(&mr.target_branch));
            let mut badges = vec![ui::badge(&mr.state).tone(if mr.is_open() {
                Tone::Success
            } else {
                Tone::Muted
            })];
            if !mr.author.is_empty() {
                badges.push(ui::badge(format!("by {}", mr.author)).tone(Tone::Muted));
            }
            ui::stack([ui::markdown(format!("{link}\n\n{branches}")), ui::row(badges)])
        }
        None if session.iid == 0 => ui::text("").tone(Tone::Muted),
        None => ui::text(format!("!{} in {}", session.iid, session.project)).tone(Tone::Muted),
    };
    ui::stack([back, title])
}

fn tabs(session: &Session) -> Node {
    let open = session.discussions.iter().flatten().filter(|d| d.is_open()).count();
    let files = session.files.as_ref().map_or(0, Vec::len);
    let selected = match session.tab {
        Tab::Files => "files",
        Tab::Discussions => "discussions",
        Tab::Drafts => "drafts",
    };
    ui::tabs(
        [
            ("files", format!("Files ({files})")),
            ("discussions", format!("Discussions ({open} open)")),
            ("drafts", format!("Drafts ({})", session.drafts.len())),
        ],
        selected,
        act("tab"),
    )
}

fn files_tab(thread: &str, session: &Session, mr: &Mr, local: bool) -> Node {
    let files = session.files.as_deref().unwrap_or(&[]);
    if files.is_empty() {
        return ui::text("This merge request changes no files.").tone(Tone::Muted);
    }
    let discussions = session.discussions.as_deref().unwrap_or(&[]);
    let items = files.iter().enumerate().map(|(index, file)| {
        let open = on_file(discussions, file).filter(|d| d.is_open()).count();
        let mut meta = Vec::new();
        if file.new_file {
            meta.push(ui::badge("new").tone(Tone::Success));
        }
        if file.deleted {
            meta.push(ui::badge("deleted").tone(Tone::Danger));
        }
        if file.renamed {
            meta.push(ui::badge("renamed").tone(Tone::Muted));
        }
        if open > 0 {
            meta.push(ui::badge(format!("{open} open")).tone(Tone::Warning));
        }
        ui::item(file.path())
            .description(if file.withheld {
                "diff not shown".to_owned()
            } else {
                format!("+{} −{}", file.added, file.removed)
            })
            .meta(meta)
            .on_click(act("file"), index.to_string())
    });
    let master = ui::list(items).selected(session.file.map(|n| n.to_string()).unwrap_or_default());
    let detail = session.file.and_then(|n| files.get(n).map(|file| (n, file)));
    ui::split(
        master,
        detail.map(|(index, file)| file_detail(thread, session, mr, local, index, file)),
        act("file-close"),
    )
    .label("File")
}

fn on_file<'a>(
    discussions: &'a [Discussion],
    file: &'a File,
) -> impl Iterator<Item = &'a Discussion> {
    discussions
        .iter()
        .filter(move |d| d.position.as_ref().and_then(|p| p.path()) == Some(file.path()))
}

fn file_detail(
    thread: &str,
    session: &Session,
    mr: &Mr,
    local: bool,
    index: usize,
    file: &File,
) -> Node {
    let mut nodes = vec![ui::heading(file.path())];
    if file.renamed {
        nodes.push(ui::text(format!("renamed from {}", file.old_path)).tone(Tone::Muted));
    }
    let mut actions = vec![ui::button("Send to agent", act("agent-file")).value(index.to_string())];
    if local && !file.deleted {
        actions.push(ui::link("Open in this thread's changes", thread, Some(file.path()), None));
    }
    nodes.push(ui::row(actions));
    if file.withheld {
        nodes.push(
            ui::text("GitLab did not send this file's diff (too large, collapsed or binary): open it in GitLab.")
                .tone(Tone::Muted),
        );
    } else if file.rows.is_empty() {
        nodes.push(ui::text("No line changes (a rename or a mode change).").tone(Tone::Muted));
    } else {
        let (text, cut) = diff::render(&file.rows, MAX_ROWS);
        nodes.push(ui::code(text));
        if cut {
            nodes.push(
                ui::text(format!(
                    "The diff is cut after {MAX_ROWS} rows; open it in GitLab for the rest."
                ))
                .tone(Tone::Muted),
            );
        }
        nodes.push(line_form(session, index, file));
    }
    let discussions = session.discussions.as_deref().unwrap_or(&[]);
    for discussion in on_file(discussions, file) {
        nodes.push(discussion_card(thread, session, mr, local, discussion));
    }
    ui::stack(nodes)
}

fn line_form(session: &Session, index: usize, file: &File) -> Node {
    let id = format!("line-{index}-{}", session.drafts.len());
    ui::form(
        id,
        "Add to drafts",
        act("line"),
        [
            ui::field("line", "Line (the number in the left or right column)", ""),
            ui::choice_field(
                "side",
                "Column",
                [("new", "right (added or unchanged line)"), ("old", "left (removed line)")],
                "new",
            ),
            ui::field("text", format!("Comment on {}", file.path()), "").multiline(),
        ],
    )
}

fn discussion_card(
    thread: &str,
    session: &Session,
    mr: &Mr,
    local: bool,
    discussion: &Discussion,
) -> Node {
    let mut head = Vec::new();
    head.push(match (discussion.resolvable, discussion.resolved) {
        (true, true) => ui::badge("resolved").tone(Tone::Success),
        (true, false) => ui::badge("open").tone(Tone::Warning),
        _ => ui::badge("comment").tone(Tone::Muted),
    });
    if let Some(position) = &discussion.position
        && let Some(path) = position.path()
    {
        let place = match position.line() {
            Some(line) => format!("{path}:{line}"),
            None => path.to_owned(),
        };
        let gone = position.head.as_deref().zip(mr.head()).is_some_and(|(then, now)| then != now);
        let in_diff = session.files.iter().flatten().any(|f| f.path() == path && !f.deleted);
        if local && in_diff && !gone {
            head.push(ui::link(place, thread, Some(path), position.line()));
        } else {
            head.push(ui::text(place).tone(Tone::Muted));
        }
        if gone {
            head.push(ui::badge("earlier version").tone(Tone::Muted));
        }
    }
    let mut nodes = vec![ui::row(head)];
    for note in &discussion.notes {
        let body: String = note.body.chars().take(MAX_NOTE_SHOWN).collect();
        nodes.push(ui::text(format!("{}: {body}", note.author)));
    }
    nodes.push(ui::row([ui::button("Send to agent", act("agent-discussion"))
        .value(&discussion.id)
        .ghost()]));
    nodes.push(ui::input(
        "Reply…",
        "Add reply to drafts",
        act(&format!("reply:{}", discussion.id)),
    ));
    ui::card(nodes)
}

fn discussions_tab(thread: &str, session: &Session, mr: &Mr, local: bool) -> Node {
    let discussions = session.discussions.as_deref().unwrap_or(&[]);
    if discussions.is_empty() {
        return ui::stack([ui::text("No discussions yet.").tone(Tone::Muted), general_input()]);
    }
    let (open, rest): (Vec<_>, Vec<_>) = discussions.iter().partition(|d| d.is_open());
    let mut nodes = Vec::new();
    if !open.is_empty() {
        nodes.push(ui::button(format!("Send {} open to agent", open.len()), act("agent-open")));
    }
    for discussion in &open {
        nodes.push(discussion_card(thread, session, mr, local, discussion));
    }
    if !rest.is_empty() {
        nodes.push(ui::details(
            format!("Resolved and other comments ({})", rest.len()),
            rest.iter().map(|d| discussion_card(thread, session, mr, local, d)),
        ));
    }
    nodes.push(general_input());
    ui::stack(nodes)
}

fn general_input() -> Node {
    ui::input("A comment on the merge request as a whole…", "Add to drafts", act("general"))
}

fn drafts_tab(session: &Session) -> Node {
    let mut nodes = Vec::new();
    if let Some((done, total)) = session.posting() {
        nodes.push(ui::text(format!("Posting to GitLab: {done} of {total}…")).tone(Tone::Muted));
    }
    if session.drafts.is_empty() {
        nodes.push(ui::text("No drafts. Comments you write wait here; nothing goes to GitLab until you confirm it.").tone(Tone::Muted));
        nodes.push(general_input());
        return ui::stack(nodes);
    }
    nodes.push(
        ui::text(
            "Drafts stay here, on your machine. Nothing is posted to GitLab until you confirm it.",
        )
        .tone(Tone::Muted),
    );
    for draft in &session.drafts {
        nodes.push(draft_card(session, draft));
    }
    nodes.push(general_input());
    if let Some(confirm) = &session.confirm {
        nodes.push(confirmation(session, confirm));
    } else if session.posting().is_none() {
        let blocked = session.can_write == Some(false) || session.drafts.iter().any(|d| d.outdated);
        let button = ui::button(
            format!("Review and post {} to GitLab…", session.drafts.len()),
            act("confirm"),
        );
        nodes.push(if blocked { button.ghost() } else { button.primary() });
    }
    ui::stack(nodes)
}

fn draft_card(session: &Session, draft: &Draft) -> Node {
    let mut nodes = vec![ui::row([
        ui::badge(match draft.kind {
            Kind::Line(_) => "line",
            Kind::General => "general",
            Kind::Reply { .. } => "reply",
        }),
        ui::text(draft.summary()).tone(Tone::Muted),
    ])];
    nodes.push(ui::text(&draft.text));
    if draft.outdated {
        nodes.push(
            ui::text("The line is not in the diff any more, so this cannot be posted on it.")
                .tone(Tone::Warning),
        );
        nodes.push(
            ui::text("Post it as a general comment that quotes the line, or delete it.")
                .tone(Tone::Muted),
        );
    }
    let mut row = Vec::new();
    if session.posting().is_none() {
        if draft.outdated {
            row.push(
                ui::button("Make it a general comment", act("as-general"))
                    .value(draft.id.to_string())
                    .ghost(),
            );
        }
        row.push(ui::button("Delete", act("draft-del")).value(draft.id.to_string()).danger());
    }
    nodes.push(ui::row(row));
    ui::card(nodes)
}

fn confirmation(session: &Session, ids: &[u32]) -> Node {
    let host = session.base.split_once("://").map_or(session.base.as_str(), |(_, h)| h);
    let who =
        session.viewer.as_deref().map_or("the token's user".to_owned(), |name| format!("@{name}"));
    let mut nodes = vec![
        ui::heading(format!("Post {} to GitLab?", ids.len())),
        ui::text(format!(
            "These will be written to merge request !{} of {} on {host} as {who}, in this order. \
             They cannot be taken back from here.",
            session.iid, session.project
        )),
    ];
    for id in ids {
        if let Some(draft) = session.drafts.iter().find(|d| d.id == *id) {
            nodes.push(ui::text(format!("• {}: {}", draft.summary(), draft.text)));
        }
    }
    if session.posting().is_none() {
        nodes.push(ui::row([
            ui::button("Post to GitLab", act("publish")).value(fingerprint(ids)).primary(),
            ui::button("Cancel", act("cancel")).ghost(),
        ]));
    }
    ui::card(nodes)
}
