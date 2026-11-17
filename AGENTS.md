# tomidev-shell

Independent project. It started as a fork of gentle-shell, but it does **not** track it:
no upstream merges, no rebases, no batch integrations.

Before any work, read `TOMIDEV.md` (goal, decisions, conflicts to remove, MVP backlog,
next step). Engram project: `tomidev-shell` (`.engram/config.json`); search topic
`tomidev-shell/fork-plan` for context.

## Porting from gentle-shell

`gentle-shell` is a source of ideas, not a parent. A change from it is ported only when
it fixes a defect this project has or adds a capability this project wants; skipping one
needs no justification.

Evaluate candidates per commit instead of merging:

```
node scripts/upstream-triage.mjs
```

It reports `clean` (applies verbatim and its imports resolve), `adapt` (content
diverged, or it lands modules wired to files removed here → manual port), `applied`
(already here) and `unportable` (edits surfaces this project removed). Port the
behavior, not the commit: RED test first, then confirm `pnpm test` and `pnpm typecheck`
stay green.

## Hard rules

- Do not push to `upstream`; it is fetch-only.
- Never commit unless explicitly asked.
