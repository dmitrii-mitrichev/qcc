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
    /// Questions asked together and answered together, resolved with
    /// [`InteractionResolution::Answers`].
    Questions { questions: Vec<Question> },
    /// A single question, as journals written before [`Self::Questions`] hold it.
    /// Nothing asks it any more; resolved with `Selected` or `Text`.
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
            Self::Questions { questions } => match questions.as_slice() {
                [only] => only.question.clone(),
                [first, ..] => format!("{} (+{} more)", first.question, questions.len() - 1),
                [] => String::from("Questions"),
            },
            Self::Question { question, .. } => question.clone(),
            Self::Secret { name, .. } => format!("The agent asks for the secret {name}"),
        }
    }

    /// The answer as it goes to the provider, or why it does not fit what was asked.
    /// Questions take [`InteractionResolution::Answers`] with an answer to each; a
    /// single question also takes `Selected` or `Text`, which become `Answers`, so
    /// the plain `--option`/`--text` keep working for it.
    pub fn accept(
        &self,
        resolution: InteractionResolution,
    ) -> Result<InteractionResolution, String> {
        let Self::Questions { questions } = self else {
            return match resolution {
                InteractionResolution::Answers { .. } => {
                    Err("answers are for questions; this asks something else".to_owned())
                }
                other => Ok(other),
            };
        };
        let answers = match resolution {
            InteractionResolution::Cancelled => return Ok(InteractionResolution::Cancelled),
            InteractionResolution::Answers { answers } => answers,
            InteractionResolution::Selected { .. } | InteractionResolution::Text { .. }
                if questions.len() != 1 =>
            {
                return Err(format!(
                    "this asks {} questions: answer each of them, in order",
                    questions.len()
                ));
            }
            InteractionResolution::Selected { option_id } => {
                vec![QuestionAnswer { selected: vec![option_id], text: None }]
            }
            InteractionResolution::Text { text } => {
                vec![QuestionAnswer { selected: Vec::new(), text: Some(text) }]
            }
        };
        if answers.len() != questions.len() {
            return Err(format!(
                "this asks {} questions, and {} answers came",
                questions.len(),
                answers.len()
            ));
        }
        for (at, (question, answer)) in questions.iter().zip(&answers).enumerate() {
            question.check(answer).map_err(|error| format!("question {}: {error}", at + 1))?;
        }
        Ok(InteractionResolution::Answers { answers })
    }
}

impl Question {
    fn check(&self, answer: &QuestionAnswer) -> Result<(), String> {
        if let Some(unknown) =
            answer.selected.iter().find(|id| !self.options.iter().any(|option| &option.id == *id))
        {
            let known: Vec<&str> = self.options.iter().map(|option| option.id.as_str()).collect();
            return Err(format!("no option {unknown:?}; the options are {}", known.join(", ")));
        }
        if !self.multi_select && answer.selected.len() > 1 {
            return Err("only one option may be chosen".to_owned());
        }
        let text = answer.text.as_deref().map(str::trim).filter(|text| !text.is_empty());
        if text.is_some() && !self.allow_text {
            return Err("it takes one of its options, not text".to_owned());
        }
        if answer.selected.is_empty() && text.is_none() {
            return Err("it has no answer".to_owned());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct QuestionOption {
    /// Unique within its question; what [`QuestionAnswer::selected`] names.
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// What choosing it would look like, shown in a monospace block.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct Question {
    /// A short title for the question's tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    #[serde(default)]
    pub options: Vec<QuestionOption>,
    #[serde(default)]
    pub multi_select: bool,
    /// Free text may be written instead of, or along with, the options.
    #[serde(default)]
    pub allow_text: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct QuestionAnswer {
    /// The ids of the chosen options.
    #[serde(default)]
    pub selected: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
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
    /// One answer per question of [`InteractionRequest::Questions`], in its order.
    Answers {
        answers: Vec<QuestionAnswer>,
    },
    /// Nobody answered: the turn settled or the session went away first.
    Cancelled,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(id: &str, multi_select: bool, allow_text: bool) -> Question {
        let option = |id: &str| QuestionOption {
            id: id.to_owned(),
            label: id.to_uppercase(),
            description: None,
            preview: None,
        };
        Question {
            header: None,
            question: format!("{id}?"),
            options: vec![option("a"), option("b")],
            multi_select,
            allow_text,
        }
    }

    fn answer(selected: &[&str], text: Option<&str>) -> QuestionAnswer {
        QuestionAnswer {
            selected: selected.iter().map(|id| (*id).to_owned()).collect(),
            text: text.map(str::to_owned),
        }
    }

    #[test]
    fn a_single_question_takes_an_option_or_text_as_its_answer() {
        let asked = InteractionRequest::Questions { questions: vec![question("q", false, true)] };
        assert_eq!(
            asked.accept(InteractionResolution::Selected { option_id: "b".into() }),
            Ok(InteractionResolution::Answers { answers: vec![answer(&["b"], None)] })
        );
        assert_eq!(
            asked.accept(InteractionResolution::Text { text: "mine".into() }),
            Ok(InteractionResolution::Answers { answers: vec![answer(&[], Some("mine"))] })
        );
        assert_eq!(
            asked.accept(InteractionResolution::Cancelled),
            Ok(InteractionResolution::Cancelled)
        );
        assert!(asked.accept(InteractionResolution::Selected { option_id: "z".into() }).is_err());
    }

    #[test]
    fn several_questions_need_an_answer_to_each_that_fits_it() {
        let asked = InteractionRequest::Questions {
            questions: vec![question("one", false, false), question("many", true, true)],
        };
        let answers = |answers: Vec<QuestionAnswer>| InteractionResolution::Answers { answers };
        let good = answers(vec![answer(&["a"], None), answer(&["a", "b"], Some("and c"))]);
        assert_eq!(asked.accept(good.clone()), Ok(good));

        assert!(asked.accept(InteractionResolution::Selected { option_id: "a".into() }).is_err());
        assert!(asked.accept(answers(vec![answer(&["a"], None)])).is_err(), "one is missing");
        let two_for_one = answers(vec![answer(&["a", "b"], None), answer(&["a"], None)]);
        assert_eq!(
            asked.accept(two_for_one),
            Err("question 1: only one option may be chosen".into())
        );
        let text_for_options = answers(vec![answer(&[], Some("x")), answer(&["a"], None)]);
        assert!(asked.accept(text_for_options).is_err());
        let blank = answers(vec![answer(&["a"], None), answer(&[], Some("  "))]);
        assert_eq!(asked.accept(blank), Err("question 2: it has no answer".into()));
    }

    #[test]
    fn answers_are_only_for_questions() {
        let approval =
            InteractionRequest::Approval { title: "Go?".into(), detail: None, options: vec![] };
        assert!(approval.accept(InteractionResolution::Answers { answers: vec![] }).is_err());
        let allow = InteractionResolution::Selected { option_id: "allow".into() };
        assert_eq!(approval.accept(allow.clone()), Ok(allow));
    }
}
