---
description: Create or update an LLM-first skill
argument-hint: "<skill idea or name>"
---
Create or update an LLM-first skill for: $ARGUMENTS

Read `docs/skill-style-guide.md` when present before creating or updating a skill (and use a project `skill-creator` skill if the repository provides one).

## Process

1. Clarify the reusable behavior, target runtime, trigger phrases, and non-goals if they are not obvious.
2. Inspect existing skills first; update an existing skill instead of creating a duplicate.
3. Create or update `skills/{kebab-name}/SKILL.md` with valid one-line frontmatter description and concise runtime instructions.
4. Put templates, schemas, or examples under `assets/`; put longer supporting docs under `references/`.
5. If the skill is part of `tomidev`, update `scripts/verify-package-files.mjs`.
6. Refresh the registry with `/skill-registry:refresh` when available, or tell the user to refresh/reload.

## Report

Return the files changed, the selected trigger phrases, any supporting files, and whether registry/package verification remains to run.
