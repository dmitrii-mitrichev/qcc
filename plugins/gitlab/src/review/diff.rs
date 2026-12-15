//! A file's unified diff as GitLab gives it, read into lines with their numbers on
//! both sides: what a comment is anchored to.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// The code before the change: a removed line.
    Old,
    /// The code after the change: an added or unchanged line.
    New,
}

impl Side {
    pub fn label(self) -> &'static str {
        match self {
            Self::Old => "old",
            Self::New => "new",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Context,
    Added,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub kind: Kind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    /// Without the leading `+`, `-` or space.
    pub text: String,
}

impl Line {
    /// The number on `side`, if the line is there.
    pub fn number(&self, side: Side) -> Option<u32> {
        match (side, self.kind) {
            (Side::Old, Kind::Removed | Kind::Context) => self.old,
            (Side::New, Kind::Added | Kind::Context) => self.new,
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Row {
    /// `@@ -a,b +c,d @@ …`
    Hunk(String),
    Line(Line),
}

pub fn parse(diff: &str) -> Vec<Row> {
    let mut rows = Vec::new();
    let (mut old, mut new) = (0u32, 0u32);
    let mut inside = false;
    for text in diff.lines() {
        if let Some(rest) = text.strip_prefix("@@") {
            if let Some((o, n)) = hunk_start(rest) {
                (old, new, inside) = (o, n, true);
                rows.push(Row::Hunk(text.to_owned()));
            }
            continue;
        }
        if !inside || text.starts_with('\\') {
            continue;
        }
        let (kind, body) = match text.chars().next() {
            Some('+') => (Kind::Added, &text[1..]),
            Some('-') => (Kind::Removed, &text[1..]),
            Some(' ') => (Kind::Context, &text[1..]),
            None => (Kind::Context, ""),
            Some(_) => continue,
        };
        let line = match kind {
            Kind::Added => Line { kind, old: None, new: Some(new), text: body.to_owned() },
            Kind::Removed => Line { kind, old: Some(old), new: None, text: body.to_owned() },
            Kind::Context => Line { kind, old: Some(old), new: Some(new), text: body.to_owned() },
        };
        if kind != Kind::Added {
            old += 1;
        }
        if kind != Kind::Removed {
            new += 1;
        }
        rows.push(Row::Line(line));
    }
    rows
}

/// `-a,b +c,d @@ …` → (a, c).
fn hunk_start(rest: &str) -> Option<(u32, u32)> {
    let mut words = rest.split_whitespace();
    let number = |word: Option<&str>, sign: char| -> Option<u32> {
        word?.strip_prefix(sign)?.split(',').next()?.parse().ok()
    };
    Some((number(words.next(), '-')?, number(words.next(), '+')?))
}

pub fn lines(rows: &[Row]) -> impl Iterator<Item = &Line> {
    rows.iter().filter_map(|row| match row {
        Row::Line(line) => Some(line),
        Row::Hunk(_) => None,
    })
}

/// The line with number `number` on `side`.
pub fn find(rows: &[Row], side: Side, number: u32) -> Option<&Line> {
    lines(rows).find(|line| line.number(side) == Some(number))
}

/// Where a line that was `quote` went: on the same side, the line with that text
/// nearest to where it was. `None` when no line has the text any more.
pub fn find_moved<'a>(rows: &'a [Row], side: Side, was: u32, quote: &str) -> Option<&'a Line> {
    lines(rows)
        .filter(|line| line.number(side).is_some() && line.text == quote)
        .min_by_key(|line| line.number(side).map_or(u32::MAX, |n| n.abs_diff(was)))
}

/// The rows as text for a panel: both numbers, the sign and the line.
pub fn render(rows: &[Row], limit: usize) -> (String, bool) {
    let mut out = String::new();
    for (shown, row) in rows.iter().enumerate() {
        if shown >= limit {
            return (out, true);
        }
        match row {
            Row::Hunk(header) => out.push_str(&format!("{header}\n")),
            Row::Line(line) => {
                let sign = match line.kind {
                    Kind::Added => '+',
                    Kind::Removed => '-',
                    Kind::Context => ' ',
                };
                let number = |n: Option<u32>| n.map_or("    ".to_owned(), |n| format!("{n:>4}"));
                out.push_str(&format!(
                    "{} {} {sign}{}\n",
                    number(line.old),
                    number(line.new),
                    line.text
                ));
            }
        }
    }
    (out, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "@@ -10,4 +10,5 @@ fn main() {\n let a = 1;\n-let b = 2;\n+let b = 3;\n+let c = 4;\n let d = 5;\n\\ No newline at end of file\n@@ -40,2 +41,2 @@\n x\n-y\n+z\n";

    #[test]
    fn lines_are_numbered_on_both_sides() {
        let rows = parse(DIFF);
        let all: Vec<_> = lines(&rows).map(|l| (l.kind, l.old, l.new, l.text.as_str())).collect();
        assert_eq!(
            all,
            [
                (Kind::Context, Some(10), Some(10), "let a = 1;"),
                (Kind::Removed, Some(11), None, "let b = 2;"),
                (Kind::Added, None, Some(11), "let b = 3;"),
                (Kind::Added, None, Some(12), "let c = 4;"),
                (Kind::Context, Some(12), Some(13), "let d = 5;"),
                (Kind::Context, Some(40), Some(41), "x"),
                (Kind::Removed, Some(41), None, "y"),
                (Kind::Added, None, Some(42), "z"),
            ]
        );
        assert!(matches!(rows[0], Row::Hunk(_)));
    }

    #[test]
    fn a_line_is_found_on_its_side() {
        let rows = parse(DIFF);
        assert_eq!(find(&rows, Side::New, 11).unwrap().text, "let b = 3;");
        assert_eq!(find(&rows, Side::Old, 11).unwrap().text, "let b = 2;");
        assert_eq!(find(&rows, Side::New, 13).unwrap().kind, Kind::Context);
        assert!(find(&rows, Side::New, 99).is_none());
        assert!(find(&rows, Side::Old, 10).unwrap().kind == Kind::Context);
    }

    #[test]
    fn a_moved_line_is_found_by_its_text() {
        let rows = parse(DIFF);
        assert_eq!(find_moved(&rows, Side::New, 30, "z").unwrap().new, Some(42));
        assert!(find_moved(&rows, Side::New, 30, "gone").is_none());
        assert!(find_moved(&rows, Side::Old, 12, "z").is_none(), "z is not an old line");
    }

    #[test]
    fn text_without_hunks_has_no_rows_and_a_long_diff_is_cut() {
        assert!(parse("Binary files differ").is_empty());
        let (text, cut) = render(&parse(DIFF), 3);
        assert!(cut);
        assert_eq!(
            text,
            "@@ -10,4 +10,5 @@ fn main() {\n  10   10  let a = 1;\n  11      -let b = 2;\n"
        );
    }
}
