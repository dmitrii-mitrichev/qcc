# Task Group: Review and fix the app's build pipeline
scope: Reviewing CI changes in the app repository, running the checks, and fixing failures.
applies_to: cwd=/work/app; reuse_rule=safe for this checkout while the CI layout stays the same

## Task 1: Fix the flaky integration job

### rollout_summary_files

- rollout_summaries/2026-11-20T10-00-00-abcd-fix_flaky_job.md (cwd=/work/app, rollout_path=/home/user/.codex/sessions/x.jsonl, updated_at=2026-11-20T10:30:00Z, thread_id=0000, outcome=success)

### keywords

- ci, integration, flaky, retry, postgres, docker, cache

## User preferences

- The user wants the full check run before any commit, not just the changed crate's tests. [Task 1]
- When a job is flaky, the user asked to find the cause rather than add retries -> look at timing and shared state first. [Task 1]
  Retries only hide it.

## Reusable knowledge

- The integration job needs Postgres 16 from the compose file in `ci/`; `ci/up.sh` starts it. [Task 1]
- `./scripts/check.sh` is the same check CI runs. [Task 1]

## Failures and how to do differently

- Running the tests without the database gives misleading timeouts; start it first. [Task 1]

# Task Group: Live check of the bridge in a temporary folder
scope: A throwaway run to see whether the agent answers.
applies_to: cwd=/tmp/live-check.Ab12; reuse_rule=only for this live check

## Task 1: Answer pong

### keywords

- probe

## User preferences

- Reply with exactly the word asked for. [Task 1]

## Reusable knowledge

- The probe folder is empty. [Task 1]

# Task Group: Old service on a folder since removed
scope: Work on a service that has moved.
applies_to: cwd=/gone/service; reuse_rule=only while the service lives there

## User preferences

- Commit messages in English, in the imperative. [Task 1]

## Reusable knowledge

- The service listened on port 8080. [Task 1]

# Task Group: A group without a folder
scope: Notes that apply nowhere in particular.

## Reusable knowledge

- Nothing to see here. [Task 1]
