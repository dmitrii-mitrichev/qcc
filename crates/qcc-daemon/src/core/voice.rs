//! Voice input: recordings turned into text by plugins with the `transcription`
//! permission. Which plugin it is and where it sends the recording is its business;
//! the core only picks the first one ready.

use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use qcc_plugin_host::{
    Outcome, PluginHandle, PluginRequest, TranscriberStatus, TranscriptionRequest,
};
use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    Empty, MAX_VOICE_AUDIO_BYTES, VoiceStatusResult, VoiceTranscribeParams, VoiceTranscribeResult,
    VoiceTranscriber,
};

use super::{Core, Responder};

/// Readiness is asked each time voice input may be offered: a plugin that cannot
/// tell at once counts as not ready.
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
/// A plugin's own request may take up to 120 s (`http.send`).
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(150);

const NO_TRANSCRIBER: &str =
    "No plugin turns speech into text: turn one on in the Plugins tab of the settings.";

enum Readiness {
    Ready(PluginHandle),
    /// Why none is, from the first one that said.
    None(String),
}

fn transcriber(plugin: &PluginHandle) -> VoiceTranscriber {
    let manifest = plugin.manifest();
    VoiceTranscriber {
        plugin: manifest.id.clone(),
        name: manifest.name.clone().unwrap_or_else(|| manifest.id.clone()),
    }
}

/// Ask every transcriber at once; the first ready in the order given wins.
async fn first_ready(plugins: Vec<PluginHandle>) -> Readiness {
    let asked: Vec<_> = plugins
        .into_iter()
        .map(|plugin| {
            tokio::spawn(async move {
                let request = PluginRequest::Transcription(TranscriptionRequest::Status);
                let answer = tokio::time::timeout(STATUS_TIMEOUT, plugin.call(request)).await;
                let status = match answer {
                    Ok(Ok(Outcome::TranscriberStatus(status))) => status,
                    Ok(Ok(other)) => {
                        tracing::warn!(
                            plugin = plugin.id(),
                            ?other,
                            "a transcriber answered its status with something else"
                        );
                        TranscriberStatus::Unavailable(format!(
                            "{} did not say whether it is ready.",
                            plugin.id()
                        ))
                    }
                    Ok(Err(error)) => TranscriberStatus::Unavailable(error.to_string()),
                    Err(_) => TranscriberStatus::Unavailable(format!(
                        "{} did not say in time whether it is ready.",
                        plugin.id()
                    )),
                };
                (plugin, status)
            })
        })
        .collect();
    let mut reason = None;
    for task in asked {
        let Ok((plugin, status)) = task.await else { continue };
        match status {
            TranscriberStatus::Ready => return Readiness::Ready(plugin),
            TranscriberStatus::Unavailable(why) => {
                reason.get_or_insert(why);
            }
        }
    }
    Readiness::None(reason.unwrap_or_else(|| NO_TRANSCRIBER.into()))
}

/// The recording in bytes, or why it is not taken.
fn decode_audio(params: &VoiceTranscribeParams) -> Result<Vec<u8>, RpcError> {
    let invalid = |message: String| RpcError::new(codes::INVALID_PARAMS, message);
    let too_long = || {
        invalid(format!(
            "The recording is too long: voice input takes up to {} MiB.",
            MAX_VOICE_AUDIO_BYTES / 1024 / 1024
        ))
    };
    if params.audio.len() > MAX_VOICE_AUDIO_BYTES.div_ceil(3) * 4 {
        return Err(too_long());
    }
    let audio = STANDARD
        .decode(params.audio.as_bytes())
        .map_err(|error| invalid(format!("voice.transcribe: the audio is not base64: {error}")))?;
    if audio.len() > MAX_VOICE_AUDIO_BYTES {
        return Err(too_long());
    }
    if audio.is_empty() {
        return Err(invalid("The recording is empty.".into()));
    }
    let mime = params.mime.trim();
    if mime.is_empty() || mime.len() > 200 || !mime.is_ascii() || mime.contains(['\r', '\n']) {
        return Err(invalid(format!("voice.transcribe: {mime:?} is not a media type")));
    }
    Ok(audio)
}

impl Core {
    /// By id, so which one is first does not depend on when each was turned on.
    fn transcribers(&self) -> Vec<PluginHandle> {
        let mut plugins: Vec<PluginHandle> = self
            .host
            .plugins()
            .iter()
            .filter(|plugin| plugin.permissions().transcription)
            .cloned()
            .collect();
        plugins.sort_by(|a, b| a.id().cmp(b.id()));
        plugins
    }

    pub(super) fn voice_status(&self, responder: Responder) {
        let plugins = self.transcribers();
        tokio::spawn(async move {
            let result = match first_ready(plugins).await {
                Readiness::Ready(plugin) => VoiceStatusResult {
                    ready: true,
                    transcriber: Some(transcriber(&plugin)),
                    reason: None,
                },
                Readiness::None(why) => {
                    VoiceStatusResult { ready: false, transcriber: None, reason: Some(why) }
                }
            };
            responder.reply(Ok(result));
        });
    }

    pub(super) fn voice_transcribe(&self, params: VoiceTranscribeParams, responder: Responder) {
        let audio = match decode_audio(&params) {
            Ok(audio) => audio,
            Err(error) => return responder.reply::<Empty>(Err(error)),
        };
        let plugins = self.transcribers();
        tokio::spawn(async move {
            let failed = |message: String| RpcError::new(codes::PLUGIN_ERROR, message);
            let plugin = match first_ready(plugins).await {
                Readiness::Ready(plugin) => plugin,
                Readiness::None(why) => return responder.reply::<Empty>(Err(failed(why))),
            };
            let request = PluginRequest::Transcription(TranscriptionRequest::Transcribe {
                audio,
                mime: params.mime.trim().to_owned(),
                hint: params.hint.filter(|hint| !hint.trim().is_empty()),
            });
            let result = match tokio::time::timeout(TRANSCRIBE_TIMEOUT, plugin.call(request)).await
            {
                Ok(Ok(Outcome::Transcript(text))) => {
                    Ok(VoiceTranscribeResult { text, transcriber: transcriber(&plugin) })
                }
                Ok(Ok(other)) => {
                    tracing::warn!(
                        plugin = plugin.id(),
                        ?other,
                        "a transcriber answered with something else"
                    );
                    Err(failed(format!("{} did not answer with text.", plugin.id())))
                }
                Ok(Err(error)) => Err(failed(error.to_string())),
                Err(_) => Err(failed("The recording was not turned into text in time.".into())),
            };
            responder.reply(result);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(audio: &str, mime: &str) -> VoiceTranscribeParams {
        VoiceTranscribeParams { audio: audio.into(), mime: mime.into(), hint: None }
    }

    #[test]
    fn a_recording_is_taken_only_whole_and_within_the_limit() {
        assert_eq!(decode_audio(&params("T1BVUw==", "audio/webm;codecs=opus")).unwrap(), b"OPUS");
        assert!(decode_audio(&params("", "audio/webm")).is_err());
        assert!(decode_audio(&params("not base64!", "audio/webm")).is_err());
        assert!(decode_audio(&params("T1BVUw==", "")).is_err());
        assert!(decode_audio(&params("T1BVUw==", "audio/webm\r\nX: y")).is_err());
        let long = STANDARD.encode(vec![0u8; MAX_VOICE_AUDIO_BYTES + 1]);
        let error = decode_audio(&params(&long, "audio/webm")).unwrap_err();
        assert!(error.message.contains("too long"), "{}", error.message);
    }
}
