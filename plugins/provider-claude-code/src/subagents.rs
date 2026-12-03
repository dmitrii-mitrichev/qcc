//! What a sub-agent hands back to the agent that started it, as Claude Code 2.1.332 says.
//!
//! A sub-agent reports in one of two ways:
//!
//! * In `auto` permission mode it calls its `SubagentHandback` tool with the report as
//!   `message`, and the `Agent` call's result says only that the report went elsewhere.
//!   The call's `tool_use_result` has it again as `handbackReport` (with `handback`:
//!   `send`, `flagged` under a warning, or `withheld`). One in the background hands back
//!   after its call returned, before its `task_notification`.
//! * Otherwise its last words are the report: the call's result wraps them in a frame
//!   for the model, and `tool_use_result.content` has them bare.
//!
//! Either way the result's text ends with the agent's id and a `<usage>` block, and
//! `tool_use_result` counts tokens, tool calls and time.

use serde_json::Value;

use qcc_plugin_sdk::json::str_field;

pub const HANDBACK_TOOL: &str = "SubagentHandback";

/// What the sub-agent spent, by its agent's count.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Spent {
    pub tokens: Option<u64>,
    pub tool_uses: Option<u64>,
    pub duration_ms: Option<u64>,
}

/// The report of a sub-agent whose call returned: `handed_back` is what its
/// `SubagentHandback` said, if it called it; `text` the call's result as the model
/// read it, which an older agent gives alone.
pub fn report(details: &Value, handed_back: Option<String>, text: &str) -> Option<String> {
    match str_field(details, "handback") {
        "withheld" => return None,
        "send" | "flagged" => {
            let report = &details["handbackReport"];
            let body = handed_back.or_else(|| report["text"].as_str().map(str::to_owned))?;
            return Some(match report["warning"].as_str() {
                Some(warning) => format!("**{warning}**\n\n{body}"),
                None => body,
            });
        }
        _ => {}
    }
    if handed_back.is_some() {
        return handed_back;
    }
    let content: Vec<&str> = details["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .filter(|text| !text.trim_start().starts_with("<tools-used-before-summary>"))
        .collect();
    if !content.is_empty() {
        return Some(content.join("\n").trim().to_owned()).filter(|text| !text.is_empty());
    }
    Some(text.to_owned())
}

pub fn spent(details: &Value, text: &str) -> Spent {
    let counted = |name: &str| details.get(name).and_then(Value::as_u64);
    let told = |name: &str| usage_line(text, name);
    Spent {
        tokens: counted("totalTokens").or_else(|| told("subagent_tokens")),
        tool_uses: counted("totalToolUseCount").or_else(|| told("tool_uses")),
        duration_ms: counted("totalDurationMs").or_else(|| told("duration_ms")),
    }
}

fn usage_line(text: &str, name: &str) -> Option<u64> {
    let usage = text.split_once("<usage>")?.1.split_once("</usage>")?.0;
    usage
        .lines()
        .find_map(|line| line.trim().strip_prefix(name)?.strip_prefix(':')?.trim().parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const STUB: &str = "  This agent's report was delivered to you as a message from \"a6\" \
        (its SubagentHandback call). Read it there; it is not repeated here.\n  \nagentId: a6 \
        (use SendMessage with to: 'a6')\n<usage>subagent_tokens: 24912\ntool_uses: 1\n\
        duration_ms: 3607</usage>";

    #[test]
    fn a_handed_back_report_stands_for_the_stub() {
        let details = json!({"handback": "send", "handbackReport": {"text": "From the result"}});
        assert_eq!(
            report(&details, Some("From the call".into()), STUB).as_deref(),
            Some("From the call")
        );
        assert_eq!(report(&details, None, STUB).as_deref(), Some("From the result"));
        let flagged = json!({"handback": "flagged",
            "handbackReport": {"text": "Report", "warning": "SECURITY WARNING"}});
        assert_eq!(report(&flagged, None, STUB).as_deref(), Some("**SECURITY WARNING**\n\nReport"));
        assert_eq!(report(&json!({"handback": "withheld"}), None, STUB), None);
    }

    #[test]
    fn a_report_in_words_is_taken_bare_and_an_old_one_as_it_came() {
        let details = json!({"content": [
            {"type": "text", "text": "<tools-used-before-summary>Read</tools-used-before-summary>\n"},
            {"type": "text", "text": "The answer is 42."}]});
        assert_eq!(report(&details, None, "framed").as_deref(), Some("The answer is 42."));
        assert_eq!(report(&Value::Null, None, "As it came").as_deref(), Some("As it came"));
    }

    #[test]
    fn what_it_spent_is_counted_or_read_from_the_usage_block() {
        let counted = json!({"totalTokens": 7, "totalToolUseCount": 2, "totalDurationMs": 9});
        let expected = Spent { tokens: Some(7), tool_uses: Some(2), duration_ms: Some(9) };
        assert_eq!(spent(&counted, STUB), expected);
        let told = Spent { tokens: Some(24912), tool_uses: Some(1), duration_ms: Some(3607) };
        assert_eq!(spent(&Value::Null, STUB), told);
        assert_eq!(spent(&Value::Null, "no usage"), Spent::default());
    }
}
