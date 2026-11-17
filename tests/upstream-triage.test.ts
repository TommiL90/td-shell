import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

// scripts/upstream-triage.mjs decides, per upstream commit, whether a change can
// be ported to this project. The verdict must reflect what the commit does to the
// files: adding a file this project never had is portable, editing a file this
// project deleted is not. Checks go through the CLI and assert the four buckets.

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
}

function commit(cwd: string, message: string): void {
	git(cwd, "add", "-A");
	git(cwd, "-c", "user.email=fixture@example.com", "-c", "user.name=Fixture", "commit", "-q", "-m", message);
}

function write(root: string, file: string, content: string): void {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), content);
}

interface Fixture {
	root: string;
	portable: string;
	removed: string;
	applied: string;
	diverged: string;
	brokenImport: string;
}

/**
 * One fixture repo where `local` is the base and `upstream` holds five commits:
 * one that only adds a file, one that edits a file `local` deleted, one whose
 * change is already present locally, one whose file content diverged, and one
 * that applies cleanly but adds a module importing a file `local` deleted.
 */
function fixture(): Fixture {
	const root = mkdtempSync(join(tmpdir(), "tomidev-upstream-triage-"));
	git(root, "init", "-q", "-b", "local");
	write(root, "lib/shared.ts", "export const shared = 1;\n");
	write(root, "lib/gone.ts", "export const gone = 1;\n");
	write(root, "lib/present.ts", "export const present = 1;\n");
	write(root, "lib/diverged.ts", "export const diverged = 1;\n");
	commit(root, "base");

	git(root, "checkout", "-q", "-b", "upstream");

	write(root, "lib/brand-new.ts", "export const brandNew = 1;\n");
	commit(root, "adds a file this project never had");
	const portable = git(root, "rev-parse", "HEAD").trim();

	write(root, "lib/gone.ts", "export const gone = 2;\n");
	commit(root, "edits a file this project deleted");
	const removed = git(root, "rev-parse", "HEAD").trim();

	write(root, "lib/shared.ts", "export const shared = 2;\n");
	commit(root, "change already present locally");
	const applied = git(root, "rev-parse", "HEAD").trim();

	write(root, "lib/diverged.ts", "export const diverged = 2;\n");
	commit(root, "change on diverged content");
	const diverged = git(root, "rev-parse", "HEAD").trim();

	// Applies cleanly, but the module it adds is wired to a file `local` removed.
	write(root, "lib/new-module.ts", 'import { gone } from "./gone.ts";\nexport const use = gone;\n');
	commit(root, "adds a module importing a deleted file");
	const brokenImport = git(root, "rev-parse", "HEAD").trim();

	// `local` mirrors what tomidev looks like: a deleted surface, an already
	// ported change, and a file that moved on independently.
	git(root, "checkout", "-q", "local");
	git(root, "rm", "-q", "lib/gone.ts");
	write(root, "lib/shared.ts", "export const shared = 2;\n");
	write(root, "lib/diverged.ts", "export const diverged = 99;\n");
	commit(root, "local fork state");

	return { root, portable, removed, applied, diverged, brokenImport };
}

function triage(root: string): string {
	return execFileSync(process.execPath, [join(process.cwd(), "scripts/upstream-triage.mjs"), "upstream", "local"], {
		cwd: root, encoding: "utf8", stdio: "pipe",
	});
}

function bucket(report: string, title: string): string[] {
	// Sections are `## Title\n\n<lines>\n`; read up to the next heading.
	const start = report.indexOf(title);
	assert.notEqual(start, -1, `missing section ${title}\n${report}`);
	const rest = report.slice(start + title.length);
	const end = rest.indexOf("\n## ");
	return (end === -1 ? rest : rest.slice(0, end))
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith("- `"))
		.map((line) => line.slice(3, 12));
}

test("a commit that only adds a file this project never had is portable, not unportable", (t) => {
	const { root, portable } = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const report = triage(root);

	assert.deepEqual(bucket(report, "## Clean (port verbatim)"), [portable.slice(0, 9)]);
	assert.ok(!bucket(report, "## Unportable").includes(portable.slice(0, 9)), "a new file must not be reported unportable");
});

test("a commit that edits a file this project deleted is unportable", (t) => {
	const { root, removed } = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const report = triage(root);

	assert.ok(bucket(report, "## Unportable").includes(removed.slice(0, 9)));
});

test("a commit whose patch already exists locally is reported applied, and a diverged one needs adaptation", (t) => {
	const { root, applied, diverged } = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const report = triage(root);

	assert.deepEqual(bucket(report, "## Already applied (no action)"), [applied.slice(0, 9)]);
	assert.ok(bucket(report, "## Needs adaptation (manual port)").includes(diverged.slice(0, 9)));
});

test("the triage never writes to the worktree it inspects", (t) => {
	const { root } = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const before = git(root, "status", "--porcelain");

	triage(root);

	assert.equal(git(root, "status", "--porcelain"), before);
});

test("a commit that applies cleanly but adds a module importing a deleted file needs adaptation", (t) => {
	const { root, brokenImport } = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const report = triage(root);
	const sha = brokenImport.slice(0, 9);

	assert.ok(!bucket(report, "## Clean (port verbatim)").includes(sha), "a module with unresolved imports is not a verbatim port");
	assert.ok(bucket(report, "## Needs adaptation (manual port)").includes(sha));
	assert.match(report, /adds modules whose imports do not exist here/);
});
