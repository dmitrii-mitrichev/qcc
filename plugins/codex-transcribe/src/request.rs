//! The transcription request as Codex sends it, though in qcc's own name
//! (`originator`, `User-Agent`), and what its answer means for the user.
//! `chatgpt.com/backend-api/transcribe` is not documented: it was read off Codex's
//! own traffic (`researches/voice-input.md`).

use qcc_plugin_sdk::http::Request;
use qcc_plugin_sdk::types::HttpReply;
use serde_json::Value;

use crate::auth::SignIn;

const CHATGPT_URL: &str = "https://chatgpt.com/backend-api/transcribe";
const API_URL: &str = "https://api.openai.com/v1/audio/transcriptions";
const MODEL: &str = "gpt-transcribe";
const TIMEOUT_MS: u64 = 60_000;
const BOUNDARY: &str = "qcc-voice-input-7c1f0e2a9b";

/// What the plugin knows of a recording.
pub struct Recording<'a> {
    pub audio: &'a [u8],
    pub mime: &'a str,
    pub hint: Option<&'a str>,
}

pub fn request(sign_in: &SignIn, recording: &Recording<'_>) -> Request {
    let mut headers =
        vec![("Content-Type".to_owned(), format!("multipart/form-data; boundary={BOUNDARY}"))];
    let url = match sign_in {
        SignIn::ChatGpt { access_token, account_id } => {
            headers.push(("Authorization".into(), format!("Bearer {access_token}")));
            if let Some(account) = account_id {
                headers.push(("chatgpt-account-id".into(), account.clone()));
            }
            headers.push(("originator".into(), "qcc".into()));
            CHATGPT_URL
        }
        SignIn::ApiKey(key) => {
            headers.push(("Authorization".into(), format!("Bearer {key}")));
            API_URL
        }
    };
    headers.push(("User-Agent".into(), format!("qcc/{}", env!("CARGO_PKG_VERSION"))));
    Request {
        method: "POST".into(),
        url: url.into(),
        headers,
        body: Some(multipart(recording)),
        timeout_ms: Some(TIMEOUT_MS),
    }
}

fn multipart(recording: &Recording<'_>) -> Vec<u8> {
    let essence = recording.mime.split(';').next().unwrap_or_default().trim();
    let essence = if essence.is_empty() { "application/octet-stream" } else { essence };
    let mut body = Vec::with_capacity(recording.audio.len() + 512);
    let mut field = |name: &str, value: &str| {
        body.extend_from_slice(
            format!(
                "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    };
    field("model", MODEL);
    if let Some(hint) = recording.hint.map(str::trim).filter(|hint| !hint.is_empty()) {
        field("prompt", hint);
    }
    body.extend_from_slice(
        format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording.{}\"\r\nContent-Type: {essence}\r\n\r\n",
            extension(essence)
        )
        .as_bytes(),
    );
    body.extend_from_slice(recording.audio);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    body
}

/// The service tells the format partly by the file name.
fn extension(essence: &str) -> &'static str {
    match essence {
        "audio/webm" | "video/webm" => "webm",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" | "video/mp4" => "m4a",
        "audio/ogg" => "ogg",
        "audio/wav" | "audio/wave" | "audio/x-wav" => "wav",
        "audio/mpeg" | "audio/mp3" => "mp3",
        _ => "bin",
    }
}

/// The text of a reply, or what went wrong in a sentence for the user. The
/// service's own words stay out of it: they are not written for the user.
pub fn transcript(sign_in: &SignIn, reply: &HttpReply) -> Result<String, String> {
    match reply.status {
        200..=299 => serde_json::from_slice::<Value>(&reply.body)
            .ok()
            .and_then(|body| body.get("text")?.as_str().map(|text| text.trim().to_owned()))
            .ok_or_else(|| "OpenAI answered in a way qcc does not understand.".into()),
        401 | 403 => Err(match sign_in {
            SignIn::ChatGpt { .. } => {
                "OpenAI did not accept your Codex sign-in: run `codex login` again.".into()
            }
            SignIn::ApiKey(_) => {
                "OpenAI did not accept the API key Codex is signed in with.".into()
            }
        }),
        413 => Err("The recording is too long for OpenAI.".into()),
        429 => Err("OpenAI asks to slow down: try again in a minute.".into()),
        500..=599 => Err(format!(
            "OpenAI could not transcribe the recording (error {}). Try again.",
            reply.status
        )),
        status => Err(format!("OpenAI refused the recording (error {status}).")),
    }
}

/// What the service said of a failure, for the log: its `detail`, briefly.
pub fn detail(reply: &HttpReply) -> Option<String> {
    let body: Value = serde_json::from_slice(&reply.body).ok()?;
    let detail = match body.get("detail").or_else(|| body.get("error")?.get("message"))? {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    Some(detail.chars().take(200).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chatgpt() -> SignIn {
        SignIn::ChatGpt { access_token: "tok".into(), account_id: Some("acc".into()) }
    }

    fn reply(status: u16, body: &str) -> HttpReply {
        HttpReply { status, headers: Vec::new(), body: body.as_bytes().to_vec() }
    }

    fn header<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
        request.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    #[test]
    fn a_chatgpt_sign_in_goes_to_the_backend_with_its_account() {
        let recording = Recording { audio: b"OPUS", mime: "audio/webm;codecs=opus", hint: None };
        let request = request(&chatgpt(), &recording);
        assert_eq!(request.url, CHATGPT_URL);
        assert_eq!(header(&request, "authorization"), Some("Bearer tok"));
        assert_eq!(header(&request, "chatgpt-account-id"), Some("acc"));
        assert_eq!(header(&request, "originator"), Some("qcc"));
        let body = String::from_utf8(request.body.unwrap()).unwrap();
        assert!(body.contains("name=\"model\"\r\n\r\ngpt-transcribe\r\n"), "{body}");
        assert!(
            body.contains(
                "filename=\"recording.webm\"\r\nContent-Type: audio/webm\r\n\r\nOPUS\r\n"
            ),
            "{body}"
        );
        assert!(!body.contains("name=\"prompt\""), "{body}");
        assert!(body.ends_with(&format!("--{BOUNDARY}--\r\n")));
    }

    #[test]
    fn an_api_key_goes_to_the_public_api_with_the_hint() {
        let recording = Recording { audio: b"AAC", mime: "audio/mp4", hint: Some("cargo, qcc") };
        let request = request(&SignIn::ApiKey("sk".into()), &recording);
        assert_eq!(request.url, API_URL);
        assert_eq!(header(&request, "authorization"), Some("Bearer sk"));
        assert_eq!(header(&request, "chatgpt-account-id"), None);
        let body = String::from_utf8(request.body.unwrap()).unwrap();
        assert!(body.contains("name=\"prompt\"\r\n\r\ncargo, qcc\r\n"), "{body}");
        assert!(body.contains("filename=\"recording.m4a\""), "{body}");
    }

    #[test]
    fn replies_turn_into_text_or_a_sentence() {
        let text =
            transcript(&chatgpt(), &reply(200, r#"{"text":" Rebase it. ","asset_ttl":"30d"}"#));
        assert_eq!(text.unwrap(), "Rebase it.");
        assert_eq!(transcript(&chatgpt(), &reply(200, r#"{"text":""}"#)).unwrap(), "");
        let expired = transcript(&chatgpt(), &reply(401, r#"{"detail":"Could not parse"}"#));
        assert!(expired.unwrap_err().contains("codex login"));
        let broken = transcript(&chatgpt(), &reply(500, r#"{"detail":"Error in ASR API"}"#));
        let broken = broken.unwrap_err();
        assert!(broken.contains("500") && !broken.contains("ASR"), "{broken}");
        assert!(transcript(&chatgpt(), &reply(200, "<html>")).is_err());
    }

    #[test]
    fn the_detail_of_a_failure_is_short() {
        assert_eq!(
            detail(&reply(500, r#"{"detail":"Error in ASR API"}"#)).unwrap(),
            "Error in ASR API"
        );
        let openai = r#"{"error":{"message":"Invalid file format."}}"#;
        assert_eq!(detail(&reply(400, openai)).unwrap(), "Invalid file format.");
        assert_eq!(detail(&reply(502, "<html>")), None);
    }
}
