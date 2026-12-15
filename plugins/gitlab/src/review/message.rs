//! What the user hands the thread's agent from a review: words that keep the link
//! with the merge request, so the agent knows where the remarks come from and
//! that answering them in GitLab is the user's to confirm.

use super::api::{Discussion, File, Mr};
use super::diff;

/// How much of a diff or of one note a message carries.
const MAX_DIFF_CHARS: usize = 20_000;
const MAX_NOTE_CHARS: usize = 3_000;

/// Who and where: the merge request every message begins with.
pub struct Subject<'a> {
    pub mr: &'a Mr,
    pub project: &'a str,
    pub server: &'a str,
    /// The thread's checkout is on the merge request's branch, so the files the
    /// agent sees are the merge request's.
    pub local: bool,
}

fn intro(subject: &Subject<'_>) -> String {
    let Subject { mr, project, server, local } = subject;
    let head =
        mr.head().map(|head| format!(", head {}", &head[..head.len().min(12)])).unwrap_or_default();
    let checkout = if *local {
        "This thread's checkout is on that branch."
    } else {
        "This thread's checkout is NOT on that branch: the file names and lines below are the merge request's, not necessarily yours."
    };
    format!(
        "From the review of GitLab merge request !{iid} \"{title}\" ({url}) in {project} on {server}: \
         {source} → {target}{head}. {checkout} \
         Nothing was written to GitLab; the user publishes replies themselves, so tell them what to say instead of posting.",
        iid = mr.iid,
        title = mr.title,
        url = mr.web_url,
        source = mr.source_branch,
        target = mr.target_branch,
    )
}

fn cut(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let kept: String = text.chars().take(limit).collect();
    format!("{kept}… [cut]")
}

fn discussion_block(mr: &Mr, discussion: &Discussion) -> String {
    let mut out = String::new();
    let place = match discussion.position.as_ref().and_then(|p| Some((p.path()?, p.line()))) {
        Some((path, Some(line))) => format!("on {path}:{line}"),
        Some((path, None)) => format!("on {path}"),
        None => "on the merge request".to_owned(),
    };
    let state = match (discussion.resolvable, discussion.resolved) {
        (true, true) => "resolved",
        (true, false) => "unresolved",
        _ => "a comment",
    };
    out.push_str(&format!("Discussion {} — {place} ({state})\n", discussion.id));
    if let Some(head) = discussion.position.as_ref().and_then(|p| p.head.as_deref())
        && mr.head().is_some_and(|now| now != head)
    {
        out.push_str("(made on an earlier version: the line may have moved)\n");
    }
    for note in &discussion.notes {
        out.push_str(&format!(
            "- {} ({}#note_{}): {}\n",
            note.author,
            mr.web_url,
            note.id,
            cut(&note.body, MAX_NOTE_CHARS)
        ));
    }
    out
}

pub fn discussions(subject: &Subject<'_>, list: &[&Discussion]) -> String {
    let mut out = intro(subject);
    out.push_str(if list.len() == 1 {
        "\n\nThe discussion to look at:\n\n"
    } else {
        "\n\nThe discussions to look at:\n\n"
    });
    for discussion in list {
        out.push_str(&discussion_block(subject.mr, discussion));
        out.push('\n');
    }
    out
}

pub fn file(subject: &Subject<'_>, file: &File, on_it: &[&Discussion]) -> String {
    let mut out = intro(subject);
    out.push_str(&format!("\n\nThe changes to look at: {}", file.path()));
    if file.renamed {
        out.push_str(&format!(" (renamed from {})", file.old_path));
    }
    out.push('\n');
    if file.withheld {
        out.push_str("GitLab did not send this file's diff (too large, collapsed or binary).\n");
    } else {
        let (text, _) = diff::render(&file.rows, usize::MAX);
        out.push_str(&format!(
            "\nDiff (old and new line numbers, then the change):\n\n{}\n",
            cut(&text, MAX_DIFF_CHARS)
        ));
    }
    if !on_it.is_empty() {
        out.push_str("\nDiscussions on this file:\n\n");
        for discussion in on_it {
            out.push_str(&discussion_block(subject.mr, discussion));
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::api;
    use super::*;

    fn subject<'a>(mr: &'a Mr, local: bool) -> Subject<'a> {
        Subject { mr, project: "group/sub/project", server: "gitlab.example.com", local }
    }

    #[test]
    fn a_discussion_keeps_its_link_with_the_merge_request() {
        let mr = api::parse_mr(include_bytes!("../../tests/fixtures/review_mr.json")).unwrap();
        let list =
            api::parse_discussions(include_bytes!("../../tests/fixtures/review_discussions.json"))
                .unwrap();
        let text = discussions(&subject(&mr, true), &[&list[0]]);
        assert!(text.contains("merge request !42 \"Review the merge request in qcc\""), "{text}");
        assert!(text.contains("group/sub/project on gitlab.example.com"));
        assert!(text.contains("Discussion d1 — on src/cache.rs:40 (unresolved)"));
        assert!(text.contains("(made on an earlier version"));
        assert!(text.contains("- bob (https://gitlab.example.com/group/sub/project/-/merge_requests/42#note_1): Should this be cached?"));
        assert!(text.contains("checkout is on that branch"));
        assert!(text.contains("Nothing was written to GitLab"));
        assert!(discussions(&subject(&mr, false), &[&list[0]]).contains("NOT on that branch"));
    }

    #[test]
    fn a_file_comes_with_its_diff_and_its_discussions() {
        let mr = api::parse_mr(include_bytes!("../../tests/fixtures/review_mr.json")).unwrap();
        let files =
            api::parse_files(include_bytes!("../../tests/fixtures/review_diffs.json")).unwrap();
        let text = file(&subject(&mr, true), &files[0], &[]);
        assert!(text.contains("The changes to look at: src/cache.rs"));
        assert!(
            text.contains("  39   39 +        self.load_cached();")
                || text.contains("+        self.load_cached();"),
            "{text}"
        );
        assert!(
            file(&subject(&mr, true), &files[3], &[]).contains("did not send this file's diff")
        );
        assert!(file(&subject(&mr, true), &files[2], &[]).contains("renamed from docs/name.md"));
    }

    #[test]
    fn long_text_is_cut() {
        assert_eq!(cut("abcdef", 3), "abc… [cut]");
        assert_eq!(cut("abc", 3), "abc");
    }
}
