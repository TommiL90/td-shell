import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import * as agentsConfig from "../lib/agents-config.ts";

const url = (path: string) => new URL(`../${path}`, import.meta.url);
const read = (path: string) => readFileSync(url(path), "utf8");
const LENSES = ["review-risk", "review-readability", "review-reliability", "review-resilience"];
const SKILL_TAGS = "delete | stdlib | native | reuse | yagni | shrink";

// Instruction-delivery checks (S19), not evidence of model adherence.
test("requesting-code-review states the review subject and selects lenses by consequence", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	assert.match(skill, /^## Review subject$/m);
	assert.ok(skill.includes("`base..head`"));
	assert.ok(skill.includes("A change that touches one concern pays for one lens"));
	assert.ok(skill.includes("Lenses reason:"));
	assert.ok(skill.includes("never as a regression"));
});

test("severe findings carry cause and evidence, and only introduced ones count toward the verdict", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	assert.ok(skill.includes("Cause: introduced | pre-existing | unknown"));
	assert.ok(skill.includes("Evidence: deterministic | inferential"));
	assert.match(skill, /^### Follow-ups$/m);
	assert.ok(skill.includes("Only `introduced` Critical and Important findings count toward the verdict"));
	assert.ok(skill.includes("never block"));
});

test("severe findings are refuted independently before one bounded correction", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	assert.ok(skill.includes("`review-refuter`"));
	assert.ok(skill.includes("one batch"));
	assert.ok(skill.includes("corroborated | refuted | inconclusive"));
	assert.ok(skill.includes("one correction batch"));
	assert.ok(skill.includes("limited to those findings"));
	assert.ok(skill.includes("never a new full sweep"));
	assert.ok(skill.includes("Needs your decision"));
});

test("a lens that could not review is reported as not reviewed, never as ready", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	assert.ok(skill.includes("`not reviewed`"));
	assert.ok(skill.includes("never counts as `Ready: Yes`"));
});

test("every lens agent reports in the skill's format and tags", () => {
	for (const lens of LENSES) {
		const agent = read(`assets/agents/${lens}.md`);
		assert.ok(agent.includes("**Cause**: introduced | pre-existing | unknown"), lens);
		assert.ok(agent.includes("**Evidence**: deterministic | inferential"), lens);
		assert.match(agent, /^### Follow-ups$/m, lens);
		assert.ok(agent.includes(`**Tags**: [none | ${SKILL_TAGS}]`), lens);
		assert.ok(agent.includes("**Inspected**:"), lens);
		assert.ok(agent.includes("not reviewed"), lens);
		assert.doesNotMatch(agent, /unnecessary-abstraction|premature-generalization/, lens);
	}
});

test("review-refuter is a packaged read-only agent that only judges supplied findings", () => {
	assert.ok(existsSync(url("assets/agents/review-refuter.md")));
	const agent = read("assets/agents/review-refuter.md");
	const frontmatter = agent.slice(0, agent.indexOf("\n---", 4));
	assert.match(frontmatter, /^name: review-refuter$/m);
	assert.doesNotMatch(frontmatter, /^\s+- (?:edit|write)$/m);
	assert.ok(agent.includes("corroborated | refuted | inconclusive"));
	assert.ok(agent.includes("Do not add new findings"));
	assert.ok(agent.includes("Do not edit"));
	assert.ok(read("scripts/verify-package-files.mjs").includes("assets/agents/review-refuter.md"));
});

test("the orchestrator defines the final checkpoint, offers review on a named risk, and routes severe findings to the refuter", () => {
	const policy = read("assets/orchestrator-verification.md");
	assert.ok(policy.includes("only on explicit request or at the final checkpoint"));
	assert.ok(policy.includes("The final checkpoint is the closure of Full Lean work"));
	assert.ok(policy.includes("offer the review in one line"));
	assert.ok(policy.includes("runs only when the user accepts"));
	assert.ok(policy.includes("`review-refuter`"));
	assert.ok(policy.includes("never rejects a Critical or Important finding alone"));
});

test("review-refuter routes like any agent: no provider review roles remain", () => {
	assert.equal("PROVIDER_REVIEW_ROLES" in agentsConfig, false);
	assert.deepEqual(
		agentsConfig.staleRoutingKeys({ "review-refuter": {}, "review-validator": {}, orchestrator: {} }, [{ name: "review-refuter" }]),
		["review-validator"],
	);
	for (const path of ["extensions/gentle-ai.ts", "extensions/gentle-agents.ts", "lib/agents-config.ts"]) {
		assert.doesNotMatch(read(path), /PROVIDER_REVIEW_ROLES|isProviderReviewRole|reviewHostRelaySelection|NATIVE_START_LENSES/, path);
	}
});
