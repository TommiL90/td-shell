# Upstream provenance

Source: https://github.com/tech-leads-club/agent-skills/tree/586a794efa688358e456b942b1849b76672115ae/packages/skills-catalog/skills/(development)/tlc-spec-lean/
Version 3.2.0, commit `586a794efa688358e456b942b1849b76672115ae`. License: LICENSE.upstream (the skill declares CC-BY-4.0).

Local changes (2026-11-30). On an update, start from upstream and reapply only these:

1. Artifacts live in `.agents/designs/` instead of `.specs/` (docs, scripts, selftest).
2. No automatic staging or commits. The plan's `**Slices done:**` line replaces one commit per slice;
   the review also covers uncommitted work and excludes changes that belong to others.
3. Task levels replace upstream's "under roughly three files" rule. They adapt Task Size and high
   risk from Organic Driven Development. Project levels take precedence.
4. Parity rules for moves, one review across repositories, reviewer model choice. Project policy comes from the
   repository, never from this skill.
