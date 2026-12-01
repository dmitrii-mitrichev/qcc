//! The task list Claude Code keeps with its task tools.
//!
//! Claude Code 2.1.332 has no `TodoWrite` in print mode (`-p`). It gives `TaskCreate`,
//! `TaskUpdate`, `TaskList` and `TaskGet` instead (deferred: the agent loads them with
//! `ToolSearch`), but only to older models (Claude 3, Claude 4 before Opus 4.7, Sonnet
//! 4.6 and Haiku 4.5, models it does not know) or when asked with
//! `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`; the Claude 5 family goes without them on purpose,
//! so the provider asks only when the user turns on its `todo-tools` setting. Unlike
//! `TodoWrite` they never say the whole list: one call adds or changes one task. So
//! the bridge keeps the list itself and reports it whole after every call that
//! changed it.
//!
//! What the tools say, as recorded:
//!
//! * `TaskCreate {subject, description, activeForm}` answers with
//!   `tool_use_result.task = {id, subject, description}` (`Task #1 created
//!   successfully: …` in text); ids are numbers in strings, counted from 1.
//! * `TaskUpdate {taskId, status?, subject?, activeForm?, …}` answers with
//!   `{success, taskId, updatedFields, statusChange: {from, to}}`. A status of
//!   `deleted` removes the task.
//! * `TaskList {}` answers with `tool_use_result.tasks = [{id, subject, status, …}]`:
//!   the whole list, which replaces what the bridge knew.
//!
//! The list outlives the process: Claude Code keeps it with the session, and a
//! resumed session goes on with it. The bridge's copy does not, so it is saved
//! (see [`Tasks::to_json`]) and handed to the bridge of the session that resumes.

use qcc_plugin_sdk::json::str_field;
use qcc_plugin_sdk::types::{Todo, TodoStatus};
use serde_json::{Value, json};

/// The task tools that read or change the list.
pub fn is_task_tool(name: &str) -> bool {
    matches!(name, "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet")
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Task {
    id: String,
    subject: String,
    /// In Claude Code's words: `pending`, `in_progress` or `completed`.
    status: String,
    active_form: Option<String>,
}

impl Task {
    fn todo(&self) -> Todo {
        Todo {
            text: self.subject.clone(),
            status: match self.status.as_str() {
                "completed" => TodoStatus::Completed,
                "in_progress" => TodoStatus::InProgress,
                _ => TodoStatus::Pending,
            },
            active_form: self.active_form.clone(),
        }
    }

    /// Take what a `TaskUpdate` input changes.
    fn update(&mut self, input: &Value) {
        if let Some(status) = input.get("status").and_then(Value::as_str) {
            status.clone_into(&mut self.status);
        }
        if let Some(subject) = input.get("subject").and_then(Value::as_str) {
            subject.clone_into(&mut self.subject);
        }
        if let Some(form) = input.get("activeForm").and_then(Value::as_str) {
            self.active_form = Some(form.to_owned());
        }
    }
}

fn text(value: &Value, field: &str) -> Option<String> {
    value.get(field).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

/// The id of a task: a string, though it is a number.
fn id(value: &Value, field: &str) -> Option<String> {
    match value.get(field)? {
        Value::String(id) if !id.is_empty() => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    }
}

/// The id in `Task #12 created successfully: …`, for an answer without details.
fn created_id(output: &str) -> Option<String> {
    let rest = output.strip_prefix("Task #")?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (!digits.is_empty()).then_some(digits)
}

/// The main agent's task list as the bridge has followed it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Tasks {
    tasks: Vec<Task>,
}

impl Tasks {
    pub fn todos(&self) -> Vec<Todo> {
        self.tasks.iter().map(Task::todo).collect()
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.tasks.iter().position(|task| task.id == id)
    }

    /// The list as it will be if the call goes through, to show while it runs;
    /// `None` when the call does not change the list or the bridge cannot tell how.
    pub fn preview(&self, name: &str, input: &Value) -> Option<Vec<Todo>> {
        let mut next = self.clone();
        match name {
            "TaskCreate" => next.tasks.push(Task {
                id: String::new(),
                subject: text(input, "subject").unwrap_or_default(),
                status: "pending".into(),
                active_form: text(input, "activeForm"),
            }),
            "TaskUpdate" => {
                let index = self.position(&id(input, "taskId")?)?;
                next.apply_update(index, input);
            }
            _ => return None,
        }
        Some(next.todos())
    }

    fn apply_update(&mut self, index: usize, input: &Value) {
        if input.get("status").and_then(Value::as_str) == Some("deleted") {
            self.tasks.remove(index);
        } else {
            self.tasks[index].update(input);
        }
    }

    /// Take a call that went through, with its input, the details Claude Code gave
    /// (`tool_use_result`) and its text. Returns the list when the call changed it.
    /// A task the bridge never heard of changes nothing: the list it has is not
    /// the agent's, and a guess would replace a right list with a wrong one.
    pub fn settle(
        &mut self,
        name: &str,
        input: &Value,
        details: &Value,
        output: &str,
    ) -> Option<Vec<Todo>> {
        match name {
            "TaskCreate" => {
                let task = &details["task"];
                let id = id(task, "id").or_else(|| created_id(output))?;
                let created = Task {
                    subject: text(task, "subject")
                        .or_else(|| text(input, "subject"))
                        .unwrap_or_default(),
                    status: "pending".into(),
                    active_form: text(input, "activeForm"),
                    id,
                };
                match self.position(&created.id) {
                    Some(index) => self.tasks[index] = created,
                    None => self.tasks.push(created),
                }
            }
            "TaskUpdate" => {
                if details.get("success").and_then(Value::as_bool) == Some(false) {
                    return None;
                }
                let index = self.position(&id(input, "taskId")?)?;
                let before = self.tasks.clone();
                self.apply_update(index, input);
                // What the tool says it did beats what it was asked.
                if let Some(to) = text(&details["statusChange"], "to")
                    && let Some(task) = self.tasks.get_mut(index)
                    && to != "deleted"
                {
                    task.status = to;
                }
                if self.tasks == before {
                    return None;
                }
            }
            "TaskList" => {
                let listed = details.get("tasks")?.as_array()?;
                let tasks: Vec<Task> = listed
                    .iter()
                    .filter_map(|task| {
                        let id = id(task, "id")?;
                        // The list carries no active forms: keep the ones known.
                        let active_form = self
                            .position(&id)
                            .and_then(|index| self.tasks[index].active_form.clone());
                        Some(Task {
                            subject: text(task, "subject").unwrap_or_default(),
                            status: text(task, "status").unwrap_or_else(|| "pending".into()),
                            active_form,
                            id,
                        })
                    })
                    .collect();
                if tasks == self.tasks {
                    return None;
                }
                self.tasks = tasks;
            }
            _ => return None,
        }
        Some(self.todos())
    }

    /// The list as saved between sessions.
    pub fn to_json(&self) -> String {
        let tasks: Vec<Value> = self
            .tasks
            .iter()
            .map(|task| {
                json!({"id": task.id, "subject": task.subject, "status": task.status,
                       "activeForm": task.active_form})
            })
            .collect();
        Value::Array(tasks).to_string()
    }

    /// A list saved with [`Tasks::to_json`]; what cannot be read is an empty list.
    pub fn from_json(saved: &str) -> Self {
        let tasks = serde_json::from_str::<Value>(saved)
            .ok()
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|task| {
                Some(Task {
                    id: id(task, "id")?,
                    subject: str_field(task, "subject").to_owned(),
                    status: text(task, "status").unwrap_or_else(|| "pending".into()),
                    active_form: text(task, "activeForm"),
                })
            })
            .collect();
        Self { tasks }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(text: &str, status: TodoStatus, active_form: Option<&str>) -> Todo {
        Todo { text: text.into(), status, active_form: active_form.map(str::to_owned) }
    }

    fn created(tasks: &mut Tasks, id: &str, subject: &str, form: &str) -> Option<Vec<Todo>> {
        tasks.settle(
            "TaskCreate",
            &json!({"subject": subject, "description": "…", "activeForm": form}),
            &json!({"task": {"id": id, "subject": subject}}),
            &format!("Task #{id} created successfully: {subject}"),
        )
    }

    #[test]
    fn creating_and_updating_tasks_keeps_the_whole_list() {
        let mut tasks = Tasks::default();
        created(&mut tasks, "1", "Write a.txt", "Writing a.txt");
        let list = created(&mut tasks, "2", "Write b.txt", "Writing b.txt").unwrap();
        assert_eq!(list.len(), 2);

        let update = json!({"taskId": "1", "status": "in_progress"});
        let preview = tasks.preview("TaskUpdate", &update).unwrap();
        assert_eq!(preview[0].status, TodoStatus::InProgress);
        assert_eq!(tasks.todos()[0].status, TodoStatus::Pending, "a preview changes nothing");
        let details = json!({"success": true, "taskId": "1", "updatedFields": ["status"],
            "statusChange": {"from": "pending", "to": "in_progress"}});
        assert_eq!(
            tasks.settle("TaskUpdate", &update, &details, "Updated task #1 status").unwrap(),
            [
                todo("Write a.txt", TodoStatus::InProgress, Some("Writing a.txt")),
                todo("Write b.txt", TodoStatus::Pending, Some("Writing b.txt")),
            ]
        );
        // Saying it again changes nothing.
        assert_eq!(tasks.settle("TaskUpdate", &update, &details, ""), None);

        let rename =
            json!({"taskId": "2", "subject": "Write c.txt", "activeForm": "Writing c.txt"});
        let list = tasks.settle("TaskUpdate", &rename, &json!({"success": true}), "").unwrap();
        assert_eq!(list[1], todo("Write c.txt", TodoStatus::Pending, Some("Writing c.txt")));

        let gone = json!({"taskId": "1", "status": "deleted"});
        let list = tasks.settle("TaskUpdate", &gone, &json!({"success": true}), "").unwrap();
        assert_eq!(list, [todo("Write c.txt", TodoStatus::Pending, Some("Writing c.txt"))]);
    }

    #[test]
    fn a_task_never_heard_of_or_a_failed_update_changes_nothing() {
        let mut tasks = Tasks::default();
        let update = json!({"taskId": "7", "status": "completed"});
        assert_eq!(tasks.preview("TaskUpdate", &update), None);
        assert_eq!(tasks.settle("TaskUpdate", &update, &json!({"success": true}), ""), None);
        created(&mut tasks, "1", "Write a.txt", "Writing a.txt");
        let done = json!({"taskId": "1", "status": "completed"});
        assert_eq!(tasks.settle("TaskUpdate", &done, &json!({"success": false}), ""), None);
        assert_eq!(tasks.todos()[0].status, TodoStatus::Pending);
    }

    #[test]
    fn a_task_list_replaces_what_the_bridge_knew_and_keeps_active_forms() {
        let mut tasks = Tasks::default();
        created(&mut tasks, "1", "Write a.txt", "Writing a.txt");
        let listed = json!({"tasks": [
            {"id": "1", "subject": "Write a.txt", "status": "completed", "blockedBy": []},
            {"id": "2", "subject": "Write b.txt", "status": "pending", "blockedBy": []}]});
        let list = tasks.settle("TaskList", &json!({}), &listed, "").unwrap();
        assert_eq!(
            list,
            [
                todo("Write a.txt", TodoStatus::Completed, Some("Writing a.txt")),
                todo("Write b.txt", TodoStatus::Pending, None),
            ]
        );
        assert_eq!(tasks.settle("TaskList", &json!({}), &listed, ""), None, "nothing new");
    }

    #[test]
    fn the_list_is_saved_and_read_back() {
        let mut tasks = Tasks::default();
        created(&mut tasks, "1", "Write a.txt", "Writing a.txt");
        // An answer without details still names the task in its text.
        tasks.settle(
            "TaskCreate",
            &json!({"subject": "Write b.txt"}),
            &Value::Null,
            "Task #2 created successfully: Write b.txt",
        );
        assert_eq!(Tasks::from_json(&tasks.to_json()), tasks);
        assert_eq!(Tasks::from_json("not json"), Tasks::default());
    }
}
