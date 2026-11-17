#!/usr/bin/env node
// Triage the commits gentle-shell has and tomidev does not, so porting is a
// decision per commit instead of a merge. Nothing here writes to the worktree:
// every verdict comes from `git apply --check` against the current HEAD.
//
//   node scripts/upstream-triage.mjs [upstreamRef] [baseRef]
//
// Verdicts, in evaluation order:
//   unportable   the commit edits a path this checkout does not have, so it
//                targets a surface tomidev removed (RDD, Desktop RPC, canvas).
//   applied      the patch reverses cleanly here: the change is already in.
//   clean        the patch applies as-is and every module it imports resolves
//                here, so it can be ported verbatim.
//   adapt        the paths exist but their content diverged, or the commit adds
//                files that import modules this project does not have: manual port.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";

const upstream = process.argv[2] ?? "upstream/main";
const base = process.argv[3] ?? "HEAD";

/** @param {string[]} args @param {string} [input] */
function git(args, input) {
	return execFileSync("git", args, {
		input,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
	});
}

/** Empty output never throws a TypeError on a failed lookup. */
function gitOrEmpty(args, input) {
	try {
		return git(args, input);
	} catch {
		return "";
	}
}

const present = new Set(gitOrEmpty(["ls-tree", "-r", "--name-only", base]).split("\n").filter(Boolean));
const commits = gitOrEmpty(["log", "--no-merges", "--format=%H", `${base}..${upstream}`]).split("\n").filter(Boolean);
const verdicts = { unportable: [], applied: [], clean: [], adapt: [] };

/**
 * True when every relative import of a file the commit adds resolves against
 * `base`. A patch that applies cleanly can still add a module wired to files this
 * checkout deleted, which is not a verbatim port.
 */
function addedImportsResolve(sha, addedFiles) {
	for (const file of addedFiles) {
		if (!/\.[cm]?tsx?$/.test(file)) continue;
		const content = gitOrEmpty(["show", `${sha}:${file}`]);
		for (const match of content.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
			const target = normalize(join(dirname(file), match[1]));
			if (present.has(target)) continue;
			if (present.has(`${target}.ts`) || present.has(`${target}.tsx`) || present.has(join(target, "index.ts"))) continue;
			return false;
		}
	}
	return true;
}

for (const sha of commits) {
	// Status letters distinguish "adds a file this project never had" (portable)
	// from "edits a file this project deleted" (unportable).
	const entries = gitOrEmpty(["show", "--name-status", "--format=", sha])
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const parts = line.split("\t");
			return { status: parts[0][0], file: parts.at(-1) ?? "" };
		})
		.filter((entry) => entry.file);
	if (entries.length === 0) continue;
	const files = entries.map((entry) => entry.file);
	const entry = { sha, subject: gitOrEmpty(["log", "-1", "--format=%s", sha]).trim(), files };
	const touchesRemovedSurface = entries.some(({ status, file }) => status !== "A" && !present.has(file));
	if (touchesRemovedSurface) {
		verdicts.unportable.push(entry);
		continue;
	}
	const patch = gitOrEmpty(["show", "--format=", "--no-renames", sha]);
	// `git apply --check` reports success through its exit code only, so the
	// exit status decides; nothing it prints is part of the verdict.
	const ok = (extra) => {
		try {
			execFileSync("git", ["apply", "--check", ...extra, "-"], { input: patch, stdio: ["pipe", "ignore", "ignore"] });
			return true;
		} catch {
			return false;
		}
	};
	if (ok(["--reverse"])) verdicts.applied.push(entry);
	else if (!ok([])) verdicts.adapt.push(entry);
	else if (!addedImportsResolve(sha, entries.filter((e) => e.status === "A").map((e) => e.file))) {
		entry.note = "adds modules whose imports do not exist here";
		verdicts.adapt.push(entry);
	} else verdicts.clean.push(entry);
}

const short = (entry) => `- \`${entry.sha.slice(0, 9)}\` ${entry.subject}${entry.note ? ` — ${entry.note}` : ""}`;
const total = Object.values(verdicts).reduce((sum, list) => sum + list.length, 0);

console.log(`# Upstream backlog: ${base}..${upstream}\n`);
console.log(
	`${total} commits upstream-only: ${verdicts.unportable.length} unportable, ` +
		`${verdicts.applied.length} already applied, ${verdicts.clean.length} clean, ` +
		`${verdicts.adapt.length} need adaptation.\n`,
);
for (const [verdict, title] of [
	["clean", "## Clean (port verbatim)"],
	["adapt", "## Needs adaptation (manual port)"],
	["applied", "## Already applied (no action)"],
	["unportable", "## Unportable (surface removed from tomidev)"],
]) {
	console.log(`${title}\n`);
	console.log(verdicts[verdict].length === 0 ? "- none" : verdicts[verdict].map(short).join("\n"));
	console.log("");
}
