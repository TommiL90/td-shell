# Upstream provenance

Source: https://github.com/tech-leads-club/agent-skills/tree/a716115fa/packages/skills-catalog/skills/(development)/tlc-spec-lean/
Version 3.3.0, commit `a716115fa`. License: LICENSE.upstream (the skill declares CC-BY-4.0).

Local changes (2026-11-30, updated to 3.3.0 on 2026-12-02). On an update, start from upstream and
reapply only these:

1. Artifacts live in `.agents/designs/` instead of `.specs/` (docs, scripts, selftest).
2. No automatic staging or commits. The plan's `**Slices done:**` line replaces one commit per slice;
   the review also covers uncommitted work and excludes changes that belong to others, and the fix
   pass ends with the report, not a commit.
3. Task levels replace upstream's "under roughly three files" rule. They adapt Task Size and high
   risk from Organic Driven Development. Project levels take precedence.
4. Parity rules for moves, one review across repositories, reviewer model choice. Project policy comes from the
   repository, never from this skill.
5. `request.md` stays, though 3.3.0 removed it: it holds the user's request verbatim before
   anything else, and it is the only spec of a Lean brief (no `plan.md`), carrying that change's
   `**Review:**` and `**Fix pass:**` lines (docs, `check_commit.py`, selftest). The plan's
   `## Answers` holds the replies verbatim, as upstream.
6. The break round's runner: `jd-judge-a` where the host has it. When the host's judges are owed for
   a difficult or ambiguous plan, their review carries the break prompt's focus and counts as the
   round, so it never runs twice. It is recorded as round 1, its passes counted as passes, so
   `validate_plan.py` still sees one round. Order with the judges: the product decisions that shape
   the plan are asked first (the judges review a settled plan), then the one round, and what it
   leaves open is asked with the plan when it is presented.
