//! The protocol tells an agent's models only once a session exists, so an agent that can say them
//! on the command line is asked there: `opencode models --verbose` prints one `provider/model` line
//! per model, each followed by its details as a JSON object spread over many lines.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt;
use std::rc::Rc;

use qcc_plugin_sdk::stdio::{ProbeParser, exit_reason};
use qcc_plugin_sdk::types::{ModelInfo, Outcome};
use serde::Deserialize;
use serde::de::{IgnoredAny, MapAccess, Visitor};

/// What qcc takes from a model's details.
#[derive(Deserialize)]
struct Details {
    /// opencode's name for the model's effort levels.
    #[serde(default)]
    variants: Keys,
    #[serde(default)]
    limit: Limit,
    #[serde(default)]
    capabilities: Capabilities,
}

#[derive(Default, Deserialize)]
struct Limit {
    context: Option<u64>,
}

#[derive(Default, Deserialize)]
struct Capabilities {
    #[serde(default)]
    input: Inputs,
}

#[derive(Default, Deserialize)]
struct Inputs {
    image: Option<bool>,
}

/// What a session needs to know of its model and [`ModelInfo`] does not carry.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ModelTraits {
    /// Tokens the model's context holds.
    pub context_window: Option<u64>,
    /// Whether the model looks at images; `None` when the agent did not say.
    pub images: Option<bool>,
}

/// The traits of every model the last listing named, by model id. Shared between the provider's
/// probe, which fills it, and its sessions, which read it whenever the model is known: a session
/// started before the listing finished still gets them.
pub type ModelTable = Rc<RefCell<HashMap<String, ModelTraits>>>;

/// An object's keys in the order the agent wrote them: effort levels go from the least to the
/// most thinking, and `serde_json`'s own map sorts them.
#[derive(Default)]
struct Keys(Vec<String>);

impl<'de> Deserialize<'de> for Keys {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct KeysVisitor;
        impl<'de> Visitor<'de> for KeysVisitor {
            type Value = Keys;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Keys, A::Error> {
                let mut keys = Vec::new();
                while let Some((key, IgnoredAny)) = map.next_entry::<String, IgnoredAny>()? {
                    keys.push(key);
                }
                Ok(Keys(keys))
            }
        }
        deserializer.deserialize_map(KeysVisitor)
    }
}

pub struct ModelsProbe {
    agent: &'static str,
    models: Vec<ModelInfo>,
    traits: HashMap<String, ModelTraits>,
    table: ModelTable,
    /// The details of the last model, while they are still coming.
    details: Option<String>,
}

impl ModelsProbe {
    pub fn new(agent: &'static str, table: ModelTable) -> Self {
        Self { agent, models: Vec::new(), traits: HashMap::new(), table, details: None }
    }

    fn finish_details(&mut self) {
        let Some(text) = self.details.take() else { return };
        let Some(model) = self.models.last_mut() else { return };
        // Details it cannot read leave the model as the plain listing has it.
        if let Ok(details) = serde_json::from_str::<Details>(&text) {
            model.efforts = details.variants.0;
            let traits = ModelTraits {
                context_window: details.limit.context,
                images: details.capabilities.input.image,
            };
            if traits != ModelTraits::default() {
                self.traits.insert(model.id.clone(), traits);
            }
        }
    }
}

impl ProbeParser for ModelsProbe {
    fn on_line(&mut self, line: &str) -> Option<Result<Outcome, String>> {
        if let Some(details) = &mut self.details {
            details.push_str(line);
            details.push('\n');
            // The object is printed indented: only its own closing brace is at the line start.
            if line.trim_end() == "}" {
                self.finish_details();
            }
            return None;
        }
        if line.trim_end() == "{" && !self.models.is_empty() {
            self.details = Some("{\n".to_owned());
            return None;
        }
        let id = line.trim();
        // Anything with spaces is a message, not a model id.
        if !id.is_empty() && !id.contains(char::is_whitespace) {
            self.models.push(ModelInfo {
                id: id.to_owned(),
                name: id.to_owned(),
                description: None,
                is_default: false,
                efforts: Vec::new(),
                // opencode does not say which level a model has unless told.
                default_effort: None,
            });
        }
        None
    }

    fn exited(&mut self, code: Option<i32>, stderr: Option<&str>) -> Result<Outcome, String> {
        self.finish_details();
        if code == Some(0) {
            *self.table.borrow_mut() = std::mem::take(&mut self.traits);
            Ok(Outcome::Models(std::mem::take(&mut self.models)))
        } else {
            Err(exit_reason(self.agent, code, stderr))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(output: &str) -> Vec<ModelInfo> {
        listed_with_traits(output).0
    }

    fn listed_with_traits(output: &str) -> (Vec<ModelInfo>, HashMap<String, ModelTraits>) {
        let table = ModelTable::default();
        let mut probe = ModelsProbe::new("opencode", table.clone());
        for line in output.lines() {
            assert!(probe.on_line(line).is_none());
        }
        let Ok(Outcome::Models(models)) = probe.exited(Some(0), None) else { panic!("no models") };
        (models, table.take())
    }

    #[test]
    fn one_model_per_line() {
        let models =
            listed("opencode/big-pickle\n\nFetching models from somewhere\nopenai/gpt-x\n");
        let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opencode/big-pickle", "openai/gpt-x"]);
    }

    #[test]
    fn verbose_details_give_the_effort_levels_in_their_order() {
        let output = r#"opencode/big-pickle
{
  "id": "big-pickle",
  "limit": {
    "context": 200000
  },
  "variants": {}
}
openai/gpt-5.4
{
  "id": "gpt-5.4",
  "capabilities": {
    "input": {
      "image": true
    }
  },
  "variants": {
    "none": {
      "reasoningEffort": "none"
    },
    "low": {
      "reasoningEffort": "low",
      "include": ["reasoning.encrypted_content"]
    },
    "medium": {},
    "high": {},
    "xhigh": {}
  }
}
zai-coding-plan/glm-5.4
{
  "id": "glm-5.4",
  "variants": {
    "low": {},
    "high": {},
    "max": {}
  }
}
"#;
        let (models, traits) = listed_with_traits(output);
        let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opencode/big-pickle", "openai/gpt-5.4", "zai-coding-plan/glm-5.4"]);
        // The context and whether it looks at images, for the models that say.
        assert_eq!(
            traits,
            HashMap::from([
                (
                    "opencode/big-pickle".to_owned(),
                    ModelTraits { context_window: Some(200_000), images: None }
                ),
                (
                    "openai/gpt-5.4".to_owned(),
                    ModelTraits { context_window: None, images: Some(true) }
                ),
            ])
        );
        assert!(models[0].efforts.is_empty());
        assert_eq!(models[1].efforts, ["none", "low", "medium", "high", "xhigh"]);
        assert_eq!(models[2].efforts, ["low", "high", "max"]);
        assert!(models.iter().all(|m| m.default_effort.is_none()));
    }

    #[test]
    fn details_that_do_not_parse_leave_the_model_without_levels() {
        let models = listed("a/b\n{\n  \"variants\": [1]\n}\nc/d\n{\n  \"id\": \"d\"\n}\n");
        let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["a/b", "c/d"]);
        assert!(models.iter().all(|m| m.efforts.is_empty()));
    }

    #[test]
    fn a_failed_listing_says_why() {
        let table = ModelTable::default();
        table.borrow_mut().insert("a/b".into(), ModelTraits::default());
        let mut probe = ModelsProbe::new("opencode", table.clone());
        assert_eq!(
            probe.exited(Some(1), Some("not logged in")),
            Err("opencode exited with code 1: not logged in".into())
        );
        assert_eq!(table.borrow().len(), 1, "a failed listing keeps what the last one found");
    }
}
