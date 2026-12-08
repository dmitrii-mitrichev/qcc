---
name: deploy-target
description: The app deploys to the staging host first, then to production by tag
metadata:
  type: project
  modified: 2026-11-14T08:57:44.712Z
---

A push to main deploys to staging; a `v*` tag deploys to production.

**Why:** production deploys need a reviewed tag.
