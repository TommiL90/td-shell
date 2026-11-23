import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";

// Issue #2909: Pi resolves a skill's relative paths against the skill's own
// directory, so a reference written from the package root or pointing to a
// missing local target sends the agent to a file that does not exist.
const skillsRoot = join(import.meta.dirname, "..", "skills");
const REFERENCE_BULLET_PATH = /^`([\w./-]+\.\w+(?:#[^`]+)?)`/;
const MARKDOWN_LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const INLINE_LOCAL_PATH = /`((?:\.\.?\/|references\/)[\w./-]+\.\w+(?:#[^`]+)?)`/g;
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function stripFencedCode(markdown: string): string {
	return markdown.replace(/^```[\s\S]*?^```[ \t]*$/gm, "");
}

function normalizeTarget(raw: string): string | undefined {
	let target = raw.trim();
	if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1).trim();
	if (!target || target.startsWith("#") || URI_SCHEME.test(target)) return undefined;
	const clean = target.split("#", 1)[0]!.split("?", 1)[0]!;
	return clean || undefined;
}

function referencePaths(markdown: string): string[] {
	const cleaned = stripFencedCode(markdown);
	const found = new Set<string>();
	for (const match of cleaned.matchAll(MARKDOWN_LINK)) {
		const path = normalizeTarget(match[1]!);
		if (path) found.add(path);
	}
	for (const match of cleaned.matchAll(INLINE_LOCAL_PATH)) {
		const path = normalizeTarget(match[1]!);
		if (path) found.add(path);
	}
	const section = /^## References\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(cleaned)?.[1] ?? "";
	for (const line of section.split("\n")) {
		const entry = line.replace(/^\s*-\s*/, "");
		// Files that live in the user's project, not in the package, cannot resolve here.
		if (/\bin the project\b/.test(entry)) continue;
		const token = REFERENCE_BULLET_PATH.exec(entry)?.[1];
		const path = token ? normalizeTarget(token) : undefined;
		if (path) found.add(path);
	}
	return [...found];
}

const skillDocs = readdirSync(skillsRoot, { withFileTypes: true }).flatMap((entry) => {
	if (!entry.isDirectory()) return [];
	const dir = join(skillsRoot, entry.name);
	const files: string[] = [];
	const skill = join(dir, "SKILL.md");
	if (existsSync(skill)) files.push(skill);
	const refsDir = join(dir, "references");
	if (existsSync(refsDir)) {
		for (const ref of readdirSync(refsDir, { withFileTypes: true })) {
			if (ref.isFile() && ref.name.endsWith(".md")) files.push(join(refsDir, ref.name));
		}
	}
	return files;
});

test("every SKILL.md and references/*.md local reference resolves relative to its own file directory", () => {
	assert.ok(skillDocs.length > 0);
	const broken = skillDocs.flatMap((file) =>
		referencePaths(readFileSync(file, "utf8"))
			.filter((path) => !existsSync(join(dirname(file), path)))
			.map((path) => `${relative(skillsRoot, file)}: ${path}`),
	);
	assert.deepEqual(broken, []);
});

test("the reference check catches body, anchor, and references/* paths while ignoring remote .md URLs and code fences", () => {
	const sample = [
		"Body links: [Plan](references/plan.md) and [Rule](references/checks.md#rule-9).",
		"Inline local path: `references/build.md#steps` and `../SKILL.md`.",
		"Remote and anchors: [README](https://example.com/README.md), [Anchor](#overview).",
		"```md",
		"[Ignored](references/does-not-exist.md)",
		"```",
		"",
		"## References",
		"",
		"- `docs/skill-style-guide.md` — guide.",
		"- `design/system.md` in the project — ignored.",
		"- `gentle-ui-design` skill — not a path.",
	].join("\n");
	assert.deepEqual(referencePaths(sample), [
		"references/plan.md",
		"references/checks.md",
		"references/build.md",
		"../SKILL.md",
		"docs/skill-style-guide.md",
	]);
	assert.equal(existsSync(join(skillsRoot, "tlc-spec-lean", "docs/skill-style-guide.md")), false);
});
