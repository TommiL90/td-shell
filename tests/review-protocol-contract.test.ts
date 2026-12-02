import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import * as agentsConfig from "../lib/agents-config.ts";

const url = (path: string) => new URL(`../${path}`, import.meta.url);
const read = (path: string) => readFileSync(url(path), "utf8");
const AXES = ["Risk", "Readability", "Reliability", "Resilience"];
const RETIRED_LENS_FILES = ["review-risk.md", "review-readability.md", "review-reliability.md", "review-resilience.md"];
const SKILL_TAGS = "delete | stdlib | native | reuse | yagni | shrink";

// Instruction-delivery checks (S19), not evidence of model adherence.
test("requesting-code-review states the review subject and selects focus axes by consequence", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	assert.match(skill, /^## Review subject$/m);
	assert.ok(skill.includes("`base..head`"));
	assert.ok(skill.includes("`code-reviewer`"));
	assert.ok(skill.includes("A change that touches one concern pays for one focus axis"));
	assert.ok(skill.includes("two or more `code-reviewer` instances in parallel"));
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

test("consolidated code-reviewer replaces the four lens agents and reports in the skill's format and tags", () => {
	for (const retired of RETIRED_LENS_FILES) {
		assert.equal(existsSync(url(`assets/agents/${retired}`)), false, `${retired} should be retired`);
	}
	assert.ok(existsSync(url("assets/agents/code-reviewer.md")));
	const agent = read("assets/agents/code-reviewer.md");
	const frontmatter = agent.slice(0, agent.indexOf("\n---", 4));
	assert.match(frontmatter, /^name: code-reviewer$/m);
	assert.doesNotMatch(frontmatter, /^\s+- (?:edit|write|codemode)$/m);
	for (const axis of AXES) {
		assert.match(agent, new RegExp(`^### ${axis}`, "m"), `missing axis ${axis}`);
	}
	assert.ok(agent.includes("**Cause**: introduced | pre-existing | unknown"));
	assert.ok(agent.includes("**Evidence**: deterministic | inferential"));
	assert.match(agent, /^### Follow-ups$/m);
	assert.ok(agent.includes(`**Tags**: [none | ${SKILL_TAGS}]`));
	assert.ok(agent.includes("**Inspected**:"));
	assert.ok(agent.includes("not reviewed"));
	assert.doesNotMatch(agent, /unnecessary-abstraction|premature-generalization/);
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

test("code review may run alone at three points, is never repeated, yields to manual projects, and sends severe findings to the refuter", () => {
	const policy = read("assets/orchestrator-verification.md");
	for (const clause of [
		"separate from the Lean review and never per task",
		"as a Lean feature closes (after its fix pass), before a merge, or after a complex, risky correction",
		"Where the project makes it manual, only suggest it",
		"Never repeat it on an unchanged diff",
		"Its own correction and recheck never start another",
		"Always report its `Code review:` line",
	]) assert.ok(policy.includes(clause), clause);
	assert.ok(policy.includes("`review-refuter`"));
	assert.ok(policy.includes("never rejects a Critical or Important finding alone"));
});

// User decision 2026-11-30: the report says whether the review ran, so the user does not repeat it by hand.
test("the review skill and the always-on prompt report whether code review ran and respect manual projects", () => {
	const skill = read("skills/requesting-code-review/SKILL.md");
	const prompt = read("tests/fixtures/primary-session-prompt/gentleman.golden.md");
	for (const text of [skill, prompt]) {
		assert.match(text, /`Code review: run/);
		assert.match(text, /`Code review: not run/);
		assert.match(text, /the project makes (?:it|this review) manual/);
	}
	assert.match(skill, /Do not repeat it unless the diff changes/);
	assert.match(skill, /feature's `review\.md`/);
	assert.match(skill, /any review the user says they ran/);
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
