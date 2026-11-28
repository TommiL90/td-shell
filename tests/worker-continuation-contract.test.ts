import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

// Ported from gentle-shell c1cafc0df / 4c563d576 (#3540): a fix goes back to the
// worker that wrote the change, resumed in its own session with
// `subagent_continue`, instead of a new worker that re-reads skills, spec and
// files from scratch. These are instruction-delivery contracts, not proof of
// model adherence.

const read = (relative: string): string => readFileSync(join(import.meta.dirname, "..", relative), "utf8");

test("full delegation continues a progressing worker instead of launching one per fix", () => {
	const full = read("assets/orchestrator-full-delegation.md");
	assert.match(full, /Continue a progressing worker \(`subagent_continue`\), never a new worker per fix\./);
});

test("the verify correction batch resumes the writer that made the change", () => {
	const verification = read("assets/orchestrator-verification.md");
	const correction = verification.split("\n").find((line) => line.startsWith("5. **One correction**"));
	assert.ok(correction, "the parallel review protocol keeps its correction step");
	assert.match(correction, /`subagent_continue`/);
	assert.match(correction, /never a new worker per fix/);
});

test("the resumed worker is told not to re-read what its session already holds", () => {
	assert.match(read("assets/agents/gentle-ai-worker.md"), /When resumed in the same child session, do not re-read skill files or spec sections you already read there/);
});
