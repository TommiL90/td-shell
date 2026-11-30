# Orchestrator — Verification (lazy-loaded)

Parent only: load when Verification fires or a delegated writer returns; not for small work.

## Project verification integration

Project workflow, artifact formats, acceptance criteria and delivery gates are authoritative. Use the project's existing plan/checks and identifiers for verification, never duplicates. The level/risk table below supplies defaults only where undefined; respect explicit incompatible procedures and clarify only unresolved conflicts. Runtime safety and exact parent-authorized command boundaries remain binding.

## Verification rule (normative)

5. **Verification rule** (normative; referenced, not restated, in the other orchestrator modules): The bounded writer always runs the exact parent-authorized commands under the delegated task's `## Verification` heading, synchronously and in the foreground, and reports each as `<command>: <observed result>` -- see `gentle-ai-worker`'s Verification contract for the exact rules, including how `## Known environmental failures` (exact pre-existing base failures) differs from any other failing required command, which still forces `status: partial`. Those foreground commands are live work, not silence: while a tool call is in flight the runner's stall watchdog uses `tool_stall_timeout_ms` (default 30 minutes) instead of the `stall_timeout_ms` idle budget. After the writer returns, the parent re-runs one reported command (the spot check) and then applies this table. The change's own focused test and suite run inline.

| Level and risk | Verification after the writer returns |
|---|---|
| Direct, `Risk: none` | Writer self-verification and the spot check stand; no separate verifier. |
| Lean brief (a named high-risk item, `Risk: item N`, is at least this) | Writer self-verification, spot check and one independent `gentle-ai-verify` at closure against `request.md`. |
| Lean plan | The same, against `request.md` and the approved `plan.md`. |

The independent verifier runs once per feature, at Lean closure: never per unit, for size, for the model or effort that wrote the change, or for a worker's summary alone. Without it the feature is INCOMPLETE. Send the prompt in `tlc-spec-lean` `references/review.md` plus a `Closure: Lean brief` or `Closure: Lean plan` line, and save its reply verbatim as `review.md`. Then make one fix pass and rerun what it affects; no second review unless the user asks. Report first what stays open, and any unreviewed fix to access, tenant isolation or stored data (runtime admits the launch on a `Risk: item N` or `Closure: <level>` line or sentence, a feature-document task line, or past the context backstop).

## Judges and consensus loop

Use judges only in Lean plan, and only when the plan is difficult or ambiguous: several defensible answers, or subtle interactions (authorization, concurrency, data, cross-service) that make a design mistake likely. Say why in one line. Size alone never counts; a clear plan, Direct and Lean brief get none, and trivial work needs no new plan. Ask the user's open decisions first. Then judges review the same project plan before execution and before the user approves it, even when the project does not define plan judges. Dispatch blind judges `jd-judge-a` and `jd-judge-b` concurrently; neither sees the other's findings. The orchestrator accepts each finding and adjusts that plan, or rejects it with evidence. Stop as soon as neither has an open severe finding, up to 3 rounds; without consensus after round 3, stop and ask the user with the unresolved debate. Respect explicit incompatible project rules. Protocol: the `consensus` skill.

## Review lenses

Code review is `requesting-code-review`, separate from the Lean review and never per task. It runs on request. It may also run on its own, when the risk justifies it, as a Lean feature closes (after its fix pass), before a merge, or after a complex, risky correction. Where the project makes it manual, only suggest it. Never repeat it on an unchanged diff; after changes, review only those. Its own correction and recheck never start another. Always report its `Code review:` line. Select lenses by consequence and dispatch each as an independent read-only reviewer with the reviewed range and intent. Findings are never applied automatically, and the orchestrator never rejects a Critical or Important finding alone: `review-refuter` judges them first, then one correction and one scoped recheck, as the skill defines. A lens never replaces the Lean review or a functional check.

## Frontend and in-browser verification

For web frontend code and UI components, prefer observed in-browser verification with `ego-browser` (Ego Lite) over simulated DOM alone: with the local dev server running (start it in background if needed), open `localhost:<port>`, take screenshots, check console errors, and cite the observed browser state in the verification result.

## Verifier preparation failure

If setup fails, stop with one **Needs your decision** result identifying the missing prerequisite and exact unrun checks as unverified. Do not keep repairing helpers. Do not automatically relaunch the verifier for the same missing prerequisite. Distinguish setup or infrastructure failure from genuine code findings. Auxiliary tooling defects remain subject to the existing correction bound. Follow **Authorized work continuity** for stop and blocker rules; scratch: `gentle-ai-verify`.

## Verification proportionality

Before adding or retaining an auxiliary gate, name its acceptance criterion, concrete threat, or authoritative contract; otherwise it must not become a delivery blocker. Do not build a framework for a bounded capability probe; use the existing command path and retain its observed result.

On overengineering warnings, remove or collapse optional artifacts and checks. State what was removed, what remains indispensable, and the next application outcome. Keep required functional checks and security controls intact; do not pass missing proof or weaken permissions.

## Parallel review protocol (gentle-shell#1731)

1. **Self-review**, required by each writer prompt, in its own session before returning: spec sections by reference (#1713), the request's authorized examples, tests, and typecheck; it fixes and continues (one correction per failing check, a second only if the same check still fails, then `partial`), reporting requirement by requirement. Low and medium risk need nothing else.
2. **One independent review per feature**, once, at Lean closure (Task Size levels) after the last unit's final self-review and the seam check: never per unit, worker cycle or retry, never inferred from the worker's summary alone. Several deliveries of one feature share it. A named item from the high-risk list in Task Size makes the feature at least Lean brief; it never adds a second run.
3. **Seam check**: after parallel units finish, one inline full-suite command (the parent spot check) catches seams between units.
4. **Verify handoff**: the review prompt with the request verbatim, the approved plan or the whole feature document, the baseline commit, paths that are not part of the work, and the probe command forms (tests, CLI, typecheck) for probes on isolated state in a fresh `mktemp -d` scratch copy, never just "read-only"; the runtime removes each subagent's own TMPDIR, which holds that copy; `gentle-ai-verify` holds the checklist. It covers every criterion plus affected interactions; final feature verification covers every `S#`. Future or unrelated requirements are out of scope, not unmet. The writer adds its useful probes as regression tests in the fix pass.
5. **One fix pass**: review blockers get one correction batch, sent to the same writer (`subagent_continue`), never a new worker per fix, then the affected checks and no second review unless the user asks. Blockers still open or checks still failing after that stop as one **Needs your decision**. Advisories never start a correction. A `partial` or `blocked` writer report gets one correction, never an extra verify run; partial, blocked, unavailable, or exhausted proof left after it becomes that one **Needs your decision**.
