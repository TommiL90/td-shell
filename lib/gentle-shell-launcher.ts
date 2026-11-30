import { basename, dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { CHILD_PACKAGE_INJECTION_ENV, encodeChildPackageInjection, type ChildPackageInjection } from "./child-package-injection.ts";
import { bundledUpdatePlan, TOMIDEV_SHELL_CONFIG_HOME_ENV } from "./gentle-shell-bundled.ts";
import { brandSchema, BRAND_NAME, GIT_SOURCE, HOME_DIRNAME, SOURCE_REPOSITORY, ENV_AGENT_HOME, ENV_PREFIX, LOG_PREFIX, BRAND_DISPLAY_NAME } from "./brand.ts";

// The gentle-shell launcher: pure, side-effect-free functions over injected
// env/fs/exec. `bin/tomidev.mjs` (T2) wires these into the real process,
// filesystem and child process so this module stays fully unit-testable.

export type LauncherCommand = "home" | "setup" | "upgrade" | "self-uninstall" | "memory";

// pi's own package-management subcommands (see pi's cli/args.ts printHelp
// "Commands" list): each is dispatched by pi itself, before pi's own flag
// parsing, purely on argv[0]. `uninstall` is pi's alias for `remove`.
export const PI_SUBCOMMANDS = ["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"] as const;

export type PiSubcommand = (typeof PI_SUBCOMMANDS)[number];

function isPiSubcommand(token: string): token is PiSubcommand {
	return (PI_SUBCOMMANDS as readonly string[]).includes(token);
}

export interface ParsedLauncherArgs {
	link: boolean;
	isolated: boolean;
	home?: string;
	packageRoot?: string;
	help: boolean;
	version: boolean;
	command?: LauncherCommand;
	commandArgs: string[];
	passthrough: string[];
	// Set when the first passthrough token is one of PI_SUBCOMMANDS (e.g.
	// `tomidev install npm:x`). It stays part of `passthrough` — this
	// field only tells buildPiInvocation to skip its extension injection, so
	// pi sees the bare subcommand it expects as argv[0].
	piSubcommand?: PiSubcommand;
	// Set only for `--version --json` (in either order, with home selectors):
	// print the version as one JSON line. Anywhere else `--json` stays a Pi
	// argument, so this field is absent and the parse is unchanged.
	json?: true;
	error?: string;
}

// Home-, upgrade- and self-uninstall-subcommand parsing is deliberately shallow:
// each only counts as the subcommand when it is argv[0], and everything after it is handed over
// untouched as commandArgs — T2 owns interpreting `home link|isolated|<path>`.
// `self-uninstall` is not `uninstall`, which stays pi's own alias for `remove`.
export function parseLauncherArgs(argv: string[]): ParsedLauncherArgs {
	if (argv[0] === "home" || argv[0] === "upgrade" || argv[0] === "self-uninstall" || argv[0] === "memory") {
		return {
			link: false,
			isolated: false,
			home: undefined,
			packageRoot: undefined,
			help: false,
			version: false,
			command: argv[0],
			commandArgs: argv.slice(1),
			passthrough: [],
			piSubcommand: undefined,
			error: undefined,
		};
	}

	let link = false;
	let isolated = false;
	let home: string | undefined;
	let packageRoot: string | undefined;
	let help = false;
	let version = false;
	let error: string | undefined;
	let command: LauncherCommand | undefined;
	let commandArgs: string[] = [];
	let piSubcommand: PiSubcommand | undefined;
	const passthrough: string[] = [];
	let separated = false;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") {
			separated = true;
			const rest = argv.slice(i + 1);
			if (passthrough.length === 0 && rest.length > 0 && isPiSubcommand(rest[0])) {
				piSubcommand = rest[0];
			}
			// After a pi subcommand the separator belongs to it, e.g.
			// `mcp add <server> -- <command>`; only a leading one is the launcher's.
			if (piSubcommand !== undefined && passthrough.length > 0) passthrough.push(arg);
			passthrough.push(...rest);
			break;
		}
		if (arg === "--link") {
			link = true;
			continue;
		}
		if (arg === "--isolated") {
			isolated = true;
			continue;
		}
		if (arg === "--help" || arg === "-h") {
			help = true;
			continue;
		}
		if (arg === "--version") {
			version = true;
			continue;
		}
		if (arg.startsWith("--home=")) {
			const value = arg.slice("--home=".length);
			if (value.length === 0) {
				error = "--home requires a non-empty path argument";
				continue;
			}
			home = value;
			continue;
		}
		if (arg === "--home") {
			const value = argv[i + 1];
			if (value === undefined || value.length === 0) {
				error = "--home requires a non-empty path argument";
				if (value !== undefined) i += 1;
				continue;
			}
			home = value;
			i += 1;
			continue;
		}
		if (arg.startsWith("--package-root=")) {
			const value = arg.slice("--package-root=".length);
			if (value.length === 0) {
				error = "--package-root requires a non-empty path argument";
				continue;
			}
			packageRoot = value;
			continue;
		}
		if (arg === "--package-root") {
			const value = argv[i + 1];
			if (value === undefined || value.length === 0) {
				error = "--package-root requires a non-empty path argument";
				if (value !== undefined) i += 1;
				continue;
			}
			packageRoot = value;
			i += 1;
			continue;
		}
		// Unlike `home`, `setup` is not restricted to argv[0]: it accepts the
		// home selectors (--link, --isolated, --home <dir>) ahead of it, same
		// as a pi subcommand would, so it provisions whichever home those
		// selectors resolve to. It is only recognised as the FIRST non-flag
		// token — once a pi subcommand (or any other passthrough token) has
		// already started, a later "setup" is just an ordinary passthrough
		// argument, same as "home" is.
		if (arg === "setup" && command === undefined && passthrough.length === 0) {
			command = "setup";
			commandArgs = argv.slice(i + 1);
			break;
		}
		// `home import-pi` likewise takes the home selectors ahead of it, so it
		// imports into the home they resolve to; any other `home` after a
		// selector stays pi's.
		if (arg === "home" && argv[i + 1] === "import-pi" && command === undefined && passthrough.length === 0) {
			command = "home";
			commandArgs = argv.slice(i + 1);
			break;
		}
		if (passthrough.length === 0 && isPiSubcommand(arg)) {
			piSubcommand = arg;
		}
		passthrough.push(arg);
	}

	if (error === undefined) {
		if (link && isolated) {
			error = "--link cannot be combined with --isolated";
		} else if (link && home !== undefined) {
			error = "--link cannot be combined with --home";
		} else if (isolated && home !== undefined) {
			error = "--isolated cannot be combined with --home";
		}
	}

	// `--version --json`: the only Pi-bound token was this one `--json` before
	// any separator, so it belongs to the launcher's own version report.
	const json = version && command === undefined && !separated && passthrough.length === 1 && passthrough[0] === "--json";
	if (json) passthrough.length = 0;

	return { link, isolated, home, packageRoot, help, version, command, commandArgs, passthrough, piSubcommand, ...(json ? { json: true as const } : {}), error };
}

// --- home resolution -------------------------------------------------------

export type HomeMode = "link" | "isolated" | "path";
export type HomeSource = "flag" | "config" | "default";

export interface ResolvedHome {
	mode: HomeMode;
	dir: string;
	source: HomeSource;
}

// A discriminated union instead of a plain `home: string` field: `resolveHome`
// switches on `mode` rather than re-parsing the raw on-disk string, and the
// `path` case carries its `dir` explicitly so a "link"/"isolated" string can
// never be mistaken for a filesystem path at the call site.
export type LauncherConfig = { mode: "link" } | { mode: "isolated" } | { mode: "path"; dir: string };

export interface ResolveHomeInput {
	args: ParsedLauncherArgs;
	env: Record<string, string | undefined>;
	homedir: string;
	config: LauncherConfig | undefined;
}

// Pi Subagents resolves `PI_CODING_AGENT_DIR || ~/.pi/agent`; this is the
// user's own pi home when no Gentle Shell session is involved.
function linkDir(env: Record<string, string | undefined>, homedir: string): string {
	return env.PI_CODING_AGENT_DIR || join(homedir, ".pi", "agent");
}

// The isolated home replaces PI_CODING_AGENT_DIR for the whole session, so the
// user's own Pi home travels in this variable for read-only features such as
// /td:stats and for `--link`. An inherited value wins: a gentle-shell
// launched from inside a Gentle Shell session sees the outer isolated home as
// PI_CODING_AGENT_DIR, so `--link` must not re-select it (#2015).
export const USER_PI_HOME_ENV = `${ENV_PREFIX}USER_PI_HOME`;
// Set by bin/tomidev.mjs only when Gentle Shell, not Herdr's Pi bridge,
// owns the pane's Herdr agent reports (extensions/gentle-herdr-agent.ts).
export const HERDR_REPORTER_ENV = `${ENV_PREFIX}HERDR_REPORTER`;

export function userPiHome(env: Record<string, string | undefined>, homedir: string): string {
	return env[USER_PI_HOME_ENV] || linkDir(env, homedir);
}

// Nobody can see or type into an editor git opens from Pi's bash tool, so
// `git rebase --continue` or a bare `git commit` would wait on it forever.
// `true` makes git keep the prepared message (or abort an empty one) instead.
// A value the user already set is kept; on Windows env names ignore case, so a
// user's `git_editor` counts too.
export const NON_INTERACTIVE_GIT_ENV = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" } as const;

export function nonInteractiveGitEnv(env: Record<string, string | undefined>, platform: string = process.platform): Record<string, string> {
	const isSet = (key: string) => platform === "win32"
		? Object.entries(env).some(([name, value]) => value !== undefined && name.toUpperCase() === key)
		: env[key] !== undefined;
	return Object.fromEntries(Object.entries(NON_INTERACTIVE_GIT_ENV).filter(([key]) => !isSet(key)));
}

// On Windows, Node keeps only the first of a set of case variants (in sorted
// order) and then skips it if it is undefined, so `{ GIT_EDITOR: undefined,
// git_editor: "vim" }` would reach the child with neither. Drop the undefined
// variants so the defined one is what gets spawned.
export function dropUndefinedCaseVariants(env: Record<string, string | undefined>, platform: string = process.platform): void {
	if (platform !== "win32") return;
	const defined = new Set(Object.entries(env).filter(([, value]) => value !== undefined).map(([name]) => name.toUpperCase()));
	for (const [name, value] of Object.entries(env)) {
		if (value === undefined && defined.has(name.toUpperCase())) delete env[name];
	}
}

export function isolatedDir(env: Record<string, string | undefined>, homedir: string): string {
	return env.TOMIDEV_HOME || join(homedir, HOME_DIRNAME, "agent");
}

// #2201: the isolated home keeps Gentle Shell's config in a gentle-ai folder
// next to its agent dir (~/.tomidev/gentle-ai by default), given to Pi as
// TOMIDEV_SHELL_CONFIG_HOME_ENV. `--link` and a custom `--home` keep the shared
// ~/.pi/gentle-ai: undefined for them.
export function standaloneConfigHome(home: ResolvedHome): string | undefined {
	if (home.mode !== "isolated") return undefined;
	const dir = resolvePath(home.dir);
	const parent = dirname(dir);
	// Only inside a tomidev home folder is the sibling Gentle Shell's own: next
	// to a custom TOMIDEV_HOME (~/myagent) it would adopt ~/gentle-ai, which
	// may be anyone's, so such homes keep the shared config home.
	return basename(dir) === "agent" && basename(parent) === HOME_DIRNAME ? join(parent, STANDALONE_CONFIG_DIRNAME) : undefined;
}

// The filesystem behind migrateStandaloneConfig; bin/tomidev.mjs wires the real one.
export interface ConfigMigrationFs {
	// lstat: a symbolic link is "other", never followed.
	kind: (path: string) => "missing" | "dir" | "file" | "other";
	// The entry names of a directory (following a linked directory); throws when unreadable.
	list: (path: string) => string[];
	// mkdir -p with mode 0700; throws on failure.
	mkdirPrivate: (path: string) => void;
	// Copies a regular file, never overwriting `to`; throws on failure.
	copyNew: (from: string, to: string) => void;
}

// Install-level main-channel state stays in ~/.pi/gentle-ai: the installer and
// `tomidev upgrade` write it outside any session (gentleAiDevBinaryRegistrationPath).
const UNMIGRATED_CONFIG_FILES = new Set(["dev-binary.json", "channel.json"]);

// #2201: the first isolated launch after the move keeps the user's settings.
// Only when `target` does not exist yet: it is created (0700), and the regular
// files of `source` are copied into it, never overwriting and never changing
// `source`, which stays for Pi; symbolic links, subdirectories and the
// main-channel files are skipped. Once the folder exists this does nothing, so
// it is a one-time snapshot. A failure is reported in `lines`, never thrown:
// it never blocks the launch.
export function migrateStandaloneConfig(input: { source: string; target: string; fs: ConfigMigrationFs }): { lines: string[] } {
	const { source, target, fs } = input;
	if (fs.kind(target) !== "missing") return { lines: [] };
	const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
	try {
		fs.mkdirPrivate(target);
	} catch (error) {
		return { lines: [`${LOG_PREFIX} could not create ${target} for your ${BRAND_DISPLAY_NAME} settings (${reason(error)}); continuing`] };
	}
	if (fs.kind(source) === "missing") return { lines: [] };
	let names: string[];
	try {
		names = fs.list(source).sort();
	} catch (error) {
		return { lines: [`${LOG_PREFIX} could not copy your settings from ${source} to ${target} (${reason(error)}); continuing`] };
	}
	const copied: string[] = [];
	const failed: string[] = [];
	for (const name of names) {
		if (UNMIGRATED_CONFIG_FILES.has(name) || fs.kind(join(source, name)) !== "file") continue;
		try {
			fs.copyNew(join(source, name), join(target, name));
			copied.push(name);
		} catch (error) {
			failed.push(`${name}: ${reason(error)}`);
		}
	}
	if (failed.length > 0) {
		return { lines: [`${LOG_PREFIX} could not copy ${failed.join("; ")} from ${source} to ${target}; continuing with ${copied.length} copied file(s)`] };
	}
	if (copied.length === 0) return { lines: [] };
	return { lines: [`${LOG_PREFIX} copied ${copied.length} settings file(s) from ${source} to ${target}, ${BRAND_DISPLAY_NAME}'s own config folder from now on (one-time copy; ${source} stays for Pi)`] };
}

// --- one-time copy from the pre-rename home (T6, S6) ------------------------

// The folder this launcher was named after. Only the one-time copy reads it:
// nothing else ever touches ~/.gentle-shell once ~/.tomidev exists.
export const LEGACY_HOME_DIRNAME = ".gentle-shell";
const LEGACY_HOME_MARKER = ".gentle-shell-home";
const LEGACY_MARKER_PREFIX = ".gentle-shell-";
// The ownership marker a home gets when this launcher creates or copies it.
export const HOME_OWNERSHIP_MARKER = ".tomidev-home";
// Written first into the staging folder and removed right before the rename, so it never reaches ~/.tomidev.
const STAGING_MARKER = ".tomidev-migrating";
// Gentle Shell's own settings folder next to the isolated agent dir (standaloneConfigHome).
export const STANDALONE_CONFIG_DIRNAME = "gentle-ai";
// Agent files copied as they are; settings.json, sessions/ and the config folder are handled apart.
const LEGACY_AGENT_FILES: readonly string[] = ["auth.json", "models-store.json", "trust.json", "subagents.json"];
export const LEGACY_HOME_COPIED_LINE = `tomidev: copied your ${BRAND_DISPLAY_NAME} data from ~/.gentle-shell to ~/.tomidev (the old folder was left untouched).`;

// The filesystem behind migrateLegacyHome; bin/tomidev.mjs wires the real one.
export interface LegacyHomeFs extends ConfigMigrationFs {
	// The text of a regular file, or undefined when the path is missing or not a regular file.
	readText: (path: string) => string | undefined;
	// An exclusive create (never overwrites), mode 0600.
	writeNew: (path: string, text: string) => void;
	// The resolved path; throws when it cannot be resolved (e.g. it does not exist).
	realpath: (path: string) => string;
	// The package name declared by dir/package.json, or undefined.
	readPackageName: (dir: string) => string | undefined;
	// A new folder named prefix plus random characters, created exclusively (mkdtemp) with mode 0700; returns its path. Throws when it cannot be created.
	makeStagingDir: (prefix: string) => string;
	// rename(2): throws rather than replace an existing target.
	rename: (from: string, to: string) => void;
	// Removes a file or folder tree this run created, never following a link.
	remove: (path: string) => void;
}

// Which launches copy: only a launch that reads or writes the default home. Never a
// bundled prefix run (its home is the prefix's own), --link, --home, a set
// TOMIDEV_HOME, --version, a plain `home` print, a `setup --dry-run` or
// `home ... --dry-run` plan, `upgrade`, `self-uninstall`, `memory`, or a pure Pi
// self-update (`update` with no arguments for Pi, see bundledUpdatePlan): that one
// returns before the home is touched. Pi subcommands that do touch the home (install,
// remove, list, config, auth, mcp, and an `update` forwarded to Pi such as --all or
// --extensions) copy first: they bootstrap and write the home, so a home created
// before the copy would make the copy skip for good.
export function legacyHomeMigrationApplies(input: { args: ParsedLauncherArgs; env: Record<string, string | undefined>; bundled: boolean }): boolean {
	const { args, env, bundled } = input;
	if (bundled || args.link || args.home !== undefined || args.version || env.TOMIDEV_HOME) return false;
	if (args.command === "home") return args.commandArgs.length > 0 && !args.commandArgs.includes("--dry-run");
	if (args.command === "setup") return !args.commandArgs.includes("--dry-run");
	if (args.command !== undefined) return false;
	if (args.piSubcommand === "update") return bundledUpdatePlan(args.passthrough).piArgs !== undefined;
	return true;
}

export interface LegacyHomeMigrationInput {
	homedir: string;
	// Read only once a copy is certain to happen (the ownership marker records it), so a
	// launch that copies nothing never touches the package version. A failed read is recorded as "unknown".
	readVersion: () => string;
	// The launching process; names its staging folder.
	pid: number;
	fs: LegacyHomeFs;
}

export type LegacyHomeMigration = { status: "skipped" } | { status: "copied"; line: string } | { status: "failed"; message: string };

// The one-time copy. It runs only while ~/.tomidev does not exist and
// ~/.gentle-shell is a real folder this launcher owned (its agent ownership
// marker or its config.json). It copies agent/auth.json, models-store.json,
// trust.json, subagents.json, settings.json (without a gentle-pi package),
// sessions/, the gentle-ai config folder and config.json (adapted to the new
// home). It never copies versions/, runtime/, current, agent/npm,
// agent/gentle-agents, caches or any old-name marker, and never writes, moves
// or deletes anything under ~/.gentle-shell. Links are never followed or
// copied, and nothing is overwritten.
//
// T6b: everything is written into a staging folder this run creates exclusively
// next to ~/.tomidev (~/.tomidev.migrating-<pid>-<random>). The ownership marker
// is written last, the staging marker is removed, and then one rename moves the
// folder to ~/.tomidev, so the home never exists half-copied. A failure removes
// only the staging folder and reports one warning; the launch continues. A
// rename that finds ~/.tomidev already there means another launch won: the
// staging folder is removed and nothing is reported. Leftover staging folders
// from an interrupted run are never reused or renamed.
export function migrateLegacyHome(input: LegacyHomeMigrationInput): LegacyHomeMigration {
	const { homedir, readVersion, pid, fs } = input;
	const target = join(homedir, HOME_DIRNAME);
	const legacy = join(homedir, LEGACY_HOME_DIRNAME);
	if (fs.kind(target) !== "missing" || fs.kind(legacy) !== "dir") return { status: "skipped" };
	const legacyAgent = join(legacy, "agent");
	const legacyConfig = join(legacy, "config.json");
	const owned = fs.kind(join(legacyAgent, LEGACY_HOME_MARKER)) === "file" || fs.kind(legacyConfig) === "file";
	if (!owned) return { status: "skipped" };
	// The marker's version is informational only: a package.json that cannot be read must never stop the copy.
	let version = "unknown";
	try {
		version = readVersion();
	} catch {
		// keep "unknown"
	}

	let staging: string | undefined;
	try {
		staging = fs.makeStagingDir(join(homedir, `${HOME_DIRNAME}.migrating-${pid}-`));
		fs.writeNew(join(staging, STAGING_MARKER), `${JSON.stringify({ createdBy: "tomidev", pid })}\n`);
		const stagedAgent = join(staging, "agent");
		fs.mkdirPrivate(stagedAgent);
		for (const name of LEGACY_AGENT_FILES) {
			if (fs.kind(join(legacyAgent, name)) === "file") fs.copyNew(join(legacyAgent, name), join(stagedAgent, name));
		}
		copyLegacySettings(fs, legacyAgent, stagedAgent);
		if (fs.kind(join(legacyAgent, "sessions")) === "dir") copyLegacyTree(fs, join(legacyAgent, "sessions"), join(stagedAgent, "sessions"));
		if (fs.kind(join(legacy, STANDALONE_CONFIG_DIRNAME)) === "dir") copyLegacyTree(fs, join(legacy, STANDALONE_CONFIG_DIRNAME), join(staging, STANDALONE_CONFIG_DIRNAME));
		// The config names the home as it will be after the rename, not the staging path.
		copyLegacyConfig(fs, { legacyConfig, legacyAgent, to: join(staging, "config.json"), newAgent: join(target, "agent") });
		fs.writeNew(join(stagedAgent, HOME_OWNERSHIP_MARKER), `${JSON.stringify({ createdBy: "tomidev", version })}\n`);
		fs.remove(join(staging, STAGING_MARKER));
	} catch (error) {
		return failedCopy(fs, error, staging);
	}
	try {
		fs.rename(staging, target);
	} catch (error) {
		if (targetExists(fs, target)) {
			discardStaging(fs, staging);
			return { status: "skipped" };
		}
		return failedCopy(fs, error, staging);
	}
	return { status: "copied", line: LEGACY_HOME_COPIED_LINE };
}

function targetExists(fs: LegacyHomeFs, path: string): boolean {
	try {
		return fs.kind(path) !== "missing";
	} catch {
		return false;
	}
}

// Removes the staging folder this run created, and nothing else. Returns the failure reason, if any.
function discardStaging(fs: LegacyHomeFs, staging: string): string | undefined {
	try {
		fs.remove(staging);
		return undefined;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

function failedCopy(fs: LegacyHomeFs, error: unknown, staging: string | undefined): LegacyHomeMigration {
	const reason = error instanceof Error ? error.message : String(error);
	let message = `tomidev: could not copy your ${BRAND_DISPLAY_NAME} data from ~/.gentle-shell to ~/.tomidev (${reason}); continuing with a new home. The old folder was left untouched; remove ~/.tomidev to retry the copy.`;
	if (staging !== undefined) {
		const removeReason = discardStaging(fs, staging);
		if (removeReason !== undefined) message = `tomidev: could not copy your ${BRAND_DISPLAY_NAME} data from ~/.gentle-shell to ~/.tomidev (${reason}), and the partial copy in ${staging} could not be removed (${removeReason}); remove it by hand, it is never used.`;
	}
	return { status: "failed", message };
}

function realpathOr(fs: LegacyHomeFs, path: string): string {
	try {
		return fs.realpath(path);
	} catch {
		return path;
	}
}

function copyLegacySettings(fs: LegacyHomeFs, legacyAgent: string, newAgent: string): void {
	const from = join(legacyAgent, "settings.json");
	const text = fs.readText(from);
	if (text === undefined) return;
	const cleaned = withoutLegacyGentlePiPackage(text, { agentDir: legacyAgent, readPackageName: fs.readPackageName });
	const to = join(newAgent, "settings.json");
	if (cleaned === undefined) fs.copyNew(from, to);
	else fs.writeNew(to, cleaned);
}

function copyLegacyConfig(fs: LegacyHomeFs, input: { legacyConfig: string; legacyAgent: string; to: string; newAgent: string }): void {
	const text = fs.readText(input.legacyConfig);
	if (text === undefined) return;
	const adapted = adaptLegacyLauncherConfig(text, { oldAgents: [input.legacyAgent, realpathOr(fs, input.legacyAgent)], newAgent: input.newAgent });
	if (adapted === undefined) fs.copyNew(input.legacyConfig, input.to);
	else fs.writeNew(input.to, adapted);
}

// Regular files and folders only, recursively: a link is never followed or
// copied, and an old-name marker is skipped wherever it sits.
function copyLegacyTree(fs: LegacyHomeFs, from: string, to: string): void {
	fs.mkdirPrivate(to);
	for (const name of fs.list(from).sort()) {
		if (name.startsWith(LEGACY_MARKER_PREFIX)) continue;
		const source = join(from, name);
		const kind = fs.kind(source);
		if (kind === "dir") copyLegacyTree(fs, source, join(to, name));
		else if (kind === "file") fs.copyNew(source, join(to, name));
	}
}

// The settings.json text without any gentle-pi package declaration (npm, any
// version, or a local path whose package.json is named gentle-pi), keeping the
// original indentation. Undefined when nothing needs to change, so the bytes are
// copied as they are; also undefined for text that is not a JSON object.
export function withoutLegacyGentlePiPackage(settingsText: string, input: { agentDir: string; readPackageName: (dir: string) => string | undefined }): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(settingsText);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
	const record = parsed as RawLauncherConfig;
	if (!Array.isArray(record.packages)) return undefined;
	const kept = record.packages.filter((entry) => !isLegacyGentlePiEntry(entry, input));
	if (kept.length === record.packages.length) return undefined;
	const { indent, trailingNewline } = detectJsonFormatting(settingsText);
	const serialized = JSON.stringify({ ...record, packages: kept }, null, indent);
	return trailingNewline ? `${serialized}\n` : serialized;
}

function isLegacyGentlePiEntry(entry: unknown, input: { agentDir: string; readPackageName: (dir: string) => string | undefined }): boolean {
	const source = entrySource(entry);
	if (source === undefined) return false;
	const kind = packageSourceKind(source);
	if (kind === "npm") return npmPackageName(source) === LEGACY_SETUP_PACKAGE.name;
	if (kind === "path") return input.readPackageName(resolvePath(input.agentDir, source)) === LEGACY_SETUP_PACKAGE.name;
	return false;
}

// The launcher config.json text with the old isolated home rewritten to the new
// one, and the setup record of the old home dropped: the new home has no
// packages yet, so it must be set up again. Other homes keep their records.
// Undefined when nothing needs to change (or the text is not a JSON object).
export function adaptLegacyLauncherConfig(configText: string, input: { oldAgents: readonly string[]; newAgent: string }): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(configText);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
	const record = parsed as RawLauncherConfig;
	const next: RawLauncherConfig = { ...record };
	let changed = false;
	if (typeof record.home === "string" && input.oldAgents.includes(record.home)) {
		next.home = input.newAgent;
		changed = true;
	}
	const provisioned = record.provisioned;
	if (typeof provisioned === "object" && provisioned !== null && !Array.isArray(provisioned)) {
		const map: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(provisioned as Record<string, unknown>)) {
			if (input.oldAgents.includes(key)) changed = true;
			else map[key] = value;
		}
		next.provisioned = map;
	}
	if (!changed) return undefined;
	const { indent, trailingNewline } = detectJsonFormatting(configText);
	const serialized = JSON.stringify(next, null, indent);
	return trailingNewline ? `${serialized}\n` : serialized;
}

export function resolveHome(input: ResolveHomeInput): ResolvedHome {
	const { args, env, homedir, config } = input;

	if (args.link) return { mode: "link", dir: userPiHome(env, homedir), source: "flag" };
	if (args.isolated) return { mode: "isolated", dir: isolatedDir(env, homedir), source: "flag" };
	if (args.home !== undefined) return { mode: "path", dir: args.home, source: "flag" };

	if (config !== undefined) {
		if (config.mode === "link") return { mode: "link", dir: userPiHome(env, homedir), source: "config" };
		if (config.mode === "isolated") return { mode: "isolated", dir: isolatedDir(env, homedir), source: "config" };
		return { mode: "path", dir: config.dir, source: "config" };
	}

	return { mode: "isolated", dir: isolatedDir(env, homedir), source: "default" };
}

// The flags that reproduce `home`'s resolved mode on a later `gentle-shell
// <flags> ...` invocation — used by remediation messages (e.g. "run
// `gentle-shell <flags> remove <source>`") so they point at the exact home
// setup provisioned instead of silently defaulting to the isolated home.
// Mirrors the three ResolvedHome modes one-to-one: "link" needs --link
// (PI_CODING_AGENT_DIR-derived dirs aren't reproducible as a literal path),
// "path" needs its --home <dir>, and "isolated" needs nothing since it's
// gentle-shell's own default when no selector is given.
export function homeSelectorFlags(home: ResolvedHome): string[] {
	if (home.mode === "link") return ["--link"];
	if (home.mode === "path") return ["--home", home.dir];
	return [];
}

// The first-run line of a separate home. `home import-pi` is offered only
// when the user's pi home has sign-ins (auth.json) to copy.
export function separateHomeHint(home: ResolvedHome, input: { piSignIns: boolean }): string {
	const base = `${LOG_PREFIX} using a separate home at ${home.dir}. Run 'tomidev --link' to reuse your pi sign-ins and chats`;
	if (!input.piSignIns) return `${base}.`;
	const command = ["tomidev", ...homeSelectorFlags(home).map(shellQuote), "home", "import-pi"].join(" ");
	return `${base}, or '${command}' to copy your sign-ins and MCP servers into this home.`;
}

export function launcherConfigPath(homedir: string): string {
	return join(homedir, HOME_DIRNAME, "config.json");
}

// Tolerant on purpose: a malformed or foreign config.json must never crash
// the launcher, it just falls through to the default isolated home.
//
// The on-disk shape stays the flat `{ "home": "link" | "isolated" | "<path>" }`
// documented in the feature scope; only the parsed, in-memory `LauncherConfig`
// is a discriminated union. Any non-empty string other than the exact literals
// "link" or "isolated" is treated as a path, including a near-miss like
// "linked" — this is deliberate: there is no separate "unrecognised mode"
// error, a typo just resolves to a (probably nonexistent) path instead.
export function parseLauncherConfig(text: string): LauncherConfig | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
	const home = (parsed as Record<string, unknown>).home;
	if (typeof home !== "string" || home.length === 0) return undefined;
	if (home === "link") return { mode: "link" };
	if (home === "isolated") return { mode: "isolated" };
	return { mode: "path", dir: home };
}

// --- provisioning marker (S7 auto-provision) --------------------------------

// Raw config.json shape as actually stored on disk: a plain object that may
// carry `home` (see LauncherConfig above), `provisioned`, and any other key
// a future feature adds. Unlike parseLauncherConfig's discriminated
// LauncherConfig, these helpers operate on (and return) the whole object so
// a write never drops a field it does not itself understand — notably
// another home's provisioned marker when `tomidev home ...` persists a
// mode change.
export type RawLauncherConfig = Record<string, unknown>;

// Tolerant like parseLauncherConfig: a missing, malformed, or foreign
// config.json resolves to an empty object rather than throwing, so a caller
// can always merge into (and write back) whatever it finds.
export function parseRawLauncherConfig(text: string | undefined): RawLauncherConfig {
	if (text === undefined) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return {};
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
	return parsed as RawLauncherConfig;
}

export interface ProvisionedEntry {
	setupVersion?: number;
	// Legacy records still establish home ownership, but need native setup once.
	gentleAi?: string;
	// Optional: a marker written before gentle-pi version tracking (S8) has
	// no `gentlePi` field at all. needsProvisioning below treats that
	// omission as "needs provisioning" rather than trusting or crashing on it.
	gentlePi?: string;
	at: string;
}

function isProvisionedEntry(value: unknown): value is ProvisionedEntry {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	if ((typeof record.setupVersion !== "number" && typeof record.gentleAi !== "string") || typeof record.at !== "string") return false;
	return record.gentlePi === undefined || typeof record.gentlePi === "string";
}

// Tolerant read of config.provisioned: a missing, non-object, or malformed
// map (or a malformed individual entry) is dropped rather than thrown, same
// tolerance policy as parseLauncherConfig above.
function provisionedMap(config: RawLauncherConfig): Record<string, ProvisionedEntry> {
	const value = config.provisioned;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
	const map: Record<string, ProvisionedEntry> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (isProvisionedEntry(entry)) map[key] = entry;
	}
	return map;
}

// The provisioning record for `homeDir` (the caller passes a realpath, so
// two different-looking paths to the same home never diverge), or undefined
// when that home has never been auto- or manually provisioned.
export function provisionedEntry(config: RawLauncherConfig, homeDir: string): ProvisionedEntry | undefined {
	return provisionedMap(config)[homeDir];
}

// Bump when the launcher-owned setup plan changes. Legacy gentleAi records
// count as stale, without losing the ownership evidence they carry.
export const SETUP_VERSION = 4;

// Compatibility alias kept for existing callers and tests; new code uses setupCheck.
export function needsProvisioning(config: RawLauncherConfig, homeDir: string, setupVersion: number, gentlePiVersion: string): boolean {
	return setupCheck(config, homeDir, setupVersion, gentlePiVersion).needsSetup;
}

export type SetupCheckReason = "never-provisioned" | "setup-changed" | "tomidev-changed";

export interface SetupCheckResult {
	needsSetup: boolean;
	reasons: SetupCheckReason[];
	// The home's provisioning record, when it has one.
	previous?: ProvisionedEntry;
}

// Why `homeDir` needs provisioning: the one comparison needsProvisioning,
// automatic setup's progress lines, and the read-only `setup --check` share.
// No record is "never-provisioned"; otherwise each change is named. A legacy
// gentleAi record counts as "setup-changed", and one without a package version
// as "tomidev-changed".
export function setupCheck(config: RawLauncherConfig, homeDir: string, setupVersion: number, gentlePiVersion: string): SetupCheckResult {
	const previous = provisionedEntry(config, homeDir);
	if (previous === undefined) return { needsSetup: true, reasons: ["never-provisioned"] };
	const reasons: SetupCheckReason[] = [];
	if (previous.setupVersion !== setupVersion || previous.gentleAi !== undefined) reasons.push("setup-changed");
	if (previous.gentlePi !== gentlePiVersion) reasons.push("tomidev-changed");
	return { needsSetup: reasons.length > 0, reasons, previous };
}

export type SetupCheckArgs = { check: false } | { check: true; json: boolean; unrecognized?: string };

// `setup --check [--json]`: read-only, so it accepts nothing else. Without
// --check this returns { check: false } and `setup` parses its own arguments
// exactly as before (a lone --json stays an unrecognized setup argument).
export function parseSetupCheckArgs(args: string[]): SetupCheckArgs {
	if (!args.includes("--check")) return { check: false };
	const json = args.includes("--json");
	const unrecognized = args.find((arg) => arg !== "--check" && arg !== "--json");
	return { check: true, json, ...(unrecognized === undefined ? {} : { unrecognized }) };
}

const SETUP_CHECK_REASON_TEXT: Record<SetupCheckReason, string> = {
	"never-provisioned": "never provisioned",
	"setup-changed": "setup changed",
	"tomidev-changed": "tomidev changed",
};

// `setup --check` exits 3 when it cannot read the launcher config or the home
// (2 stays argument errors): its report then says why, never with a path.
export const SETUP_CHECK_ERROR_EXIT_CODE = 3;
const SETUP_CHECK_SCHEMA = brandSchema("setup-check", 1);

export function setupCheckErrorMessage(error: unknown): string {
	const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
	return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
		? `could not read the launcher config or home (${code})`
		: "could not read the launcher config or home";
}

// The failed check: one `{schema, error}` JSON line (stdout) or one text line (stderr).
export function describeSetupCheckError(message: string, json: boolean): string {
	return json ? JSON.stringify({ schema: SETUP_CHECK_SCHEMA, error: message }) : `${BRAND_NAME} setup --check: ${message}`;
}

// The `setup --check` report: one `tomidev.setup-check/v1` JSON line (the home
// mode only, never its directory) or one readable line. `foreign` is a home
// automatic setup never touches: a --link home, or one homeIsForeign in
// bin/tomidev.mjs rejects.
export function describeSetupCheck(result: Pick<SetupCheckResult, "needsSetup" | "reasons">, options: { home: ResolvedHome; foreign: boolean; json: boolean }): string {
	const { home, foreign, json } = options;
	if (json) {
		return JSON.stringify({ schema: SETUP_CHECK_SCHEMA, needsSetup: result.needsSetup, home: { mode: home.mode }, reasons: result.reasons, foreign });
	}
	if (!result.needsSetup) return `${LOG_PREFIX} ${home.dir} is set up`;
	const why = result.reasons.map((reason) => SETUP_CHECK_REASON_TEXT[reason]).join(", ");
	const foreignNote = foreign ? `; not created by ${BRAND_DISPLAY_NAME}, so it is never set up automatically` : "";
	// An isolated home is named explicitly: when the saved default is another
	// home, a bare `tomidev setup` would set up that one instead.
	const selectors = home.mode === "isolated" ? ["--isolated"] : homeSelectorFlags(home);
	const command = [BRAND_NAME, ...selectors.map(shellQuote), "setup"].join(" ");
	return `${LOG_PREFIX} ${home.dir} needs setup (${why}${foreignNote}); run \`${command}\``;
}

// Preserve other homes and unrelated config keys; never mutate the input.
export function recordProvisioned(config: RawLauncherConfig, homeDir: string, setupVersion: number, gentlePiVersion: string, now: string): RawLauncherConfig {
	return { ...config, provisioned: { ...provisionedMap(config), [homeDir]: { setupVersion, gentlePi: gentlePiVersion, at: now } } };
}

// --- pi runtime resolution ---------------------------------------------------

export type PiRuntimeKind = "env" | "bundled" | "path";

export interface PiRuntime {
	kind: PiRuntimeKind;
	command: string;
	args: string[];
	// Only ever set for kind "bundled": the adjacent peer's and the
	// gentle-shell-managed install's version both come from a package.json
	// already read into memory, so main() can run checkPiVersion(runtime.version)
	// without spawning a process just to print it back (#2096).
	version?: string;
}

export interface PiRuntimeDeps {
	env: Record<string, string | undefined>;
	resolveBundledCli: () => { path: string; version: string } | undefined;
	findOnPath: (name: string) => string | undefined;
	nodeExecPath: string;
}

export function resolvePiRuntime(deps: PiRuntimeDeps): PiRuntime | undefined {
	const envOverride = deps.env.TOMIDEV_PI;
	if (envOverride !== undefined && envOverride.length > 0) return { kind: "env", command: envOverride, args: [] };

	const bundledCli = deps.resolveBundledCli();
	if (bundledCli !== undefined) return { kind: "bundled", command: deps.nodeExecPath, args: [bundledCli.path], version: bundledCli.version };

	const onPath = deps.findOnPath("pi");
	if (onPath !== undefined) return { kind: "path", command: onPath, args: [] };

	return undefined;
}

export function missingPiMessage(): string {
	return [
		"No pi runtime could be found. Pick one of:",
		"  - Set TOMIDEV_PI to the path of a pi executable.",
		"  - Install @earendil-works/pi-coding-agent next to tomidev (it ships as an optional peer dependency).",
		"  - Install pi and make sure it is on your PATH.",
	].join("\n");
}

// --- pi version gate ---------------------------------------------------------

export const MIN_PI_VERSION = "1.2.0";

export type PiVersionCheck = { ok: true; version: string } | { ok: false; message: string; version?: string };

const VERSION_PATTERN = /v?(\d+)\.(\d+)\.(\d+)/;

function compareVersions(a: readonly [number, number, number], b: readonly [number, number, number]): number {
	for (let i = 0; i < 3; i += 1) {
		if (a[i] !== b[i]) return a[i] - b[i];
	}
	return 0;
}

export function checkPiVersion(output: string, minimum: string = MIN_PI_VERSION): PiVersionCheck {
	const match = VERSION_PATTERN.exec(output);
	if (!match) {
		return { ok: false, message: `Could not determine the pi version from "${output.trim()}" (need at least ${minimum}).` };
	}
	const version = `${match[1]}.${match[2]}.${match[3]}`;
	const minimumMatch = VERSION_PATTERN.exec(minimum);
	if (!minimumMatch) throw new Error(`invalid minimum version "${minimum}"`);
	const found: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const wanted: [number, number, number] = [Number(minimumMatch[1]), Number(minimumMatch[2]), Number(minimumMatch[3])];
	if (compareVersions(found, wanted) < 0) {
		return { ok: false, version, message: `pi version ${version} is older than the required minimum ${minimum}.` };
	}
	return { ok: true, version };
}

// --- packaging drift guard -----------------------------------------------------

export interface PackageJsonPeerShape {
	peerDependencies?: Record<string, string>;
}

export type PeerVersionPinCheck = { ok: true; pinned: string } | { ok: false; message: string };

// Keeps the MIN_PI_VERSION drift-guard test's failure readable: a missing
// peerDependencies block, a missing peer entry, or a malformed range must
// fail with a clear assertion message, not a raw TypeError from indexing an
// undefined value the way a direct `packageJson.peerDependencies[peerName]`
// lookup would.
export function checkPeerVersionPin(packageJson: PackageJsonPeerShape, peerName: string, minVersion: string): PeerVersionPinCheck {
	const peerDependencies = packageJson.peerDependencies;
	if (peerDependencies === undefined) {
		return { ok: false, message: "package.json is missing a peerDependencies block" };
	}
	const pinned = peerDependencies[peerName];
	if (typeof pinned !== "string") {
		return { ok: false, message: `package.json peerDependencies is missing "${peerName}"` };
	}
	if (!/^>=\d+\.\d+\.\d+$/.test(pinned)) {
		return { ok: false, message: `package.json peerDependencies["${peerName}"] ("${pinned}") is not a simple >=x.y.z range` };
	}
	const version = pinned.replace(/^>=/, "");
	if (version !== minVersion) {
		return { ok: false, message: `MIN_PI_VERSION ("${minVersion}") does not match the pinned peer range ("${pinned}")` };
	}
	return { ok: true, pinned };
}

// --- settings.json package declaration detection --------------------------

// Matches the raw git URL forms pi accepts without a `git:` prefix.
const GIT_URL_PATTERN = /^(?:https?|ssh|git):\/\//;

function entrySource(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (entry !== null && typeof entry === "object") {
		const source = (entry as Record<string, unknown>).source;
		if (typeof source === "string") return source;
	}
	return undefined;
}

export type PackageSourceKind = "npm" | "git" | "path";

// A settings `packages` entry is npm- or git-sourced only via an explicit
// `npm:`/`git:` prefix or a bare git URL; every other source (relative or
// absolute) is a local path, per pi's own package-source rules.
export function packageSourceKind(source: string): PackageSourceKind {
	if (source.startsWith("npm:")) return "npm";
	if (source.startsWith("git:")) return "git";
	if (GIT_URL_PATTERN.test(source)) return "git";
	return "path";
}

function npmSourceDeclaresGentlePi(source: string): boolean {
	return source === "npm:tomidev" || source.startsWith("npm:tomidev@");
}

// npm:<name> or npm:<name>@<version>, tolerating a scoped `@scope/name`: only
// the first `@` *after* the leading scope marker starts a version suffix.
function npmPackageName(source: string): string {
	const spec = source.slice("npm:".length);
	if (spec.startsWith("@")) {
		const versionAt = spec.indexOf("@", 1);
		return versionAt === -1 ? spec : spec.slice(0, versionAt);
	}
	const versionAt = spec.indexOf("@");
	return versionAt === -1 ? spec : spec.slice(0, versionAt);
}

function parseSettingsPackages(settingsText: string | undefined): unknown[] | undefined {
	if (settingsText === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(settingsText);
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null) return undefined;
	const packages = (parsed as Record<string, unknown>).packages;
	return Array.isArray(packages) ? packages : undefined;
}

function packageEntryDeclaresGentlePi(entry: unknown): boolean {
	const source = entrySource(entry);
	return source !== undefined && packageSourceKind(source) === "npm" && npmSourceDeclaresGentlePi(source);
}

// Deprecated: recognises only an `npm:gentle-pi` declaration. Kept as a thin
// compatibility wrapper over the pre-existing behaviour for any caller that
// only cares about the npm case; findGentlePiDeclaration below also detects
// a path package whose own package.json names it "gentle-pi".
export function settingsDeclareGentlePi(settingsText: string | undefined): boolean {
	const packages = parseSettingsPackages(settingsText);
	if (packages === undefined) return false;
	return packages.some(packageEntryDeclaresGentlePi);
}

// One launcher-owned companion plan. Pi owns all package/settings mutations.
export const SETUP_COMPANION_SOURCES: readonly string[] = [
	"npm:gentle-engram",
	"npm:pi-web-access",
	"npm:pi-btw",
	"npm:pi-antigravity",
	"npm:pi-cursor-sdk",
	"npm:pi-claude-bridge",
];

export function missingSetupCompanions(settingsText: string | undefined): string[] {
	const packages = parseSettingsPackages(settingsText) ?? [];
	return SETUP_COMPANION_SOURCES.filter((candidate) => !packages.some((entry) => {
		const source = entrySource(entry);
		return source !== undefined && packageSourceKind(source) === "npm" && npmPackageName(source) === npmPackageName(candidate);
	}));
}

/** Launcher-owned global MCP entries merged into the agent home on setup. */
export const SETUP_DEFAULT_MCP_SERVERS = {
	context7: {
		command: "npx",
		args: ["-y", "@upstash/context7-mcp@latest"],
		exposure: "direct",
	},
} as const;

export function planSetupDefaultMcpServers(mcpText: string | undefined): { text: string; added: string[] } | undefined {
	let mcpServers: Record<string, unknown>;
	if (mcpText === undefined) {
		mcpServers = {};
	} else {
		let parsed: unknown;
		try {
			parsed = JSON.parse(mcpText);
		} catch {
			return undefined;
		}
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const servers = (parsed as Record<string, unknown>).mcpServers;
		if (servers === undefined) {
			mcpServers = {};
		} else if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
			return undefined;
		} else {
			mcpServers = { ...(servers as Record<string, unknown>) };
		}
	}
	const added: string[] = [];
	for (const [name, entry] of Object.entries(SETUP_DEFAULT_MCP_SERVERS)) {
		if (name in mcpServers) continue;
		mcpServers[name] = { ...entry };
		added.push(name);
	}
	if (added.length === 0) return undefined;
	return { text: `${JSON.stringify({ mcpServers }, null, 2)}\n`, added };
}

// rpiv conflicts with our ask_user_question. gentle-pi is handled separately
// as a one-time migration from this tool's old package name, not an exclusion
// contract with another installer.
const POST_INSTALL_REMOVAL_PACKAGES = [
	{ name: "@juicesharp/rpiv-ask-user-question", source: "npm:@juicesharp/rpiv-ask-user-question" },
];
const LEGACY_SETUP_PACKAGE = { name: "gentle-pi", source: "npm:gentle-pi" };

// Scans a settings.json `packages` list (same string/object-source parsing
// as settingsDeclareGentlePi/findGentlePiDeclaration above) for any entry
// whose npm package name matches POST_INSTALL_REMOVAL_PACKAGES, at any
// version spec. Returns each match's canonical unversioned source, deduped,
// in the order those packages first appear in `packages` — never the
// declared (possibly versioned) source text, since the caller always removes
// the bare package.
export function postInstallRemovals(settingsText: string | undefined): string[] {
	const packages = parseSettingsPackages(settingsText);
	if (packages === undefined) return [];

	const found: string[] = [];
	for (const entry of packages) {
		const source = entrySource(entry);
		if (source === undefined || packageSourceKind(source) !== "npm") continue;
		const name = npmPackageName(source);
		const match = [...POST_INSTALL_REMOVAL_PACKAGES, LEGACY_SETUP_PACKAGE].find((candidate) => candidate.name === name);
		if (match !== undefined && !found.includes(match.source)) found.push(match.source);
	}
	return found;
}

export type GentlePiDeclaration = { kind: "npm" } | { kind: "path"; dir: string };

export interface FindGentlePiDeclarationOptions {
	agentDir: string;
	// Injected fs reader: returns <dir>/package.json's "name" field, or
	// undefined when the file is missing, unreadable, or has no string name.
	readPackageName: (dir: string) => string | undefined;
}

// Detects a settings.json `packages` entry that already loads gentle-pi,
// either as `npm:gentle-pi[@version]` or as a local path (string or object
// `source`) whose own package.json declares `"name": "gentle-pi"`. Path
// entries are resolved relative to `opts.agentDir`, matching how pi itself
// resolves a settings-relative local path.
export function findGentlePiDeclaration(settingsText: string | undefined, opts: FindGentlePiDeclarationOptions): GentlePiDeclaration | undefined {
	const packages = parseSettingsPackages(settingsText);
	if (packages === undefined) return undefined;

	for (const entry of packages) {
		const source = entrySource(entry);
		if (source === undefined) continue;
		const kind = packageSourceKind(source);
		if (kind === "npm" && npmSourceDeclaresGentlePi(source)) return { kind: "npm" };
		if (kind === "path") {
			const dir = resolvePath(opts.agentDir, source);
			if (opts.readPackageName(dir) === "tomidev") return { kind: "path", dir };
		}
	}
	return undefined;
}

// --- take-over decision ---------------------------------------------------

export interface DecideTakeOverInput {
	declaration: GentlePiDeclaration | undefined;
	realPackageRoot: string;
	// realpath of the declared path dir, when declaration.kind === "path".
	// Falls back to the raw declared dir when the caller could not realpath
	// it (for example the directory does not exist).
	realDeclaredDir?: string;
	// True when the user passed --package-root explicitly: forces a
	// take-over even for a matching npm declaration, so a different
	// checkout can always be tested on demand.
	packageRootExplicit: boolean;
}

export function decideTakeOver(input: DecideTakeOverInput): boolean {
	if (input.packageRootExplicit) return true;
	if (input.declaration === undefined) return false;
	if (input.declaration.kind === "npm") return false;
	const realDeclaredDir = input.realDeclaredDir ?? input.declaration.dir;
	return realDeclaredDir !== input.realPackageRoot;
}

// --- other-package injection planning --------------------------------------

export interface OtherPackageInjectionsInput {
	settingsText: string | undefined;
	agentDir: string;
	// The gentle-pi declaration being taken over: its own entry is excluded
	// from the result, since it is injected separately as the launcher's
	// own packageRoot.
	skip: GentlePiDeclaration;
	// Existence check for each resolved package directory, injected so this
	// function stays pure and unit-testable without a real filesystem. A
	// declared package whose directory does not exist (a hand-edited
	// settings.json, a failed or interrupted `pi install`, or an npm store
	// laid out somewhere other than <agentDir>/npm/node_modules) is skipped
	// with a warning instead of being handed to pi as an unresolvable `-e`,
	// which pi's module loader fails on with "Cannot find module" (R3-001).
	// Defaults to always-true so a caller that only cares about the pure
	// string resolution (most existing unit tests) does not need to supply
	// a filesystem stub.
	isDirectory?: (dir: string) => boolean;
	// Realpath resolver applied to a settings path entry's resolved
	// directory before comparing it against `skip`. bin/tomidev.mjs's
	// --package-root take-over passes `skip.dir` as an already-realpath'd
	// directory; without also realpath'ing the settings entry here, a
	// settings path entry reaching that same physical directory through a
	// symlink is not recognised as the package being taken over and gets
	// re-injected as a second, redundant -e for it
	// (R4-forced-root-symlink-double-injection). Defaults to identity so
	// this function stays pure and existing callers keep comparing raw
	// strings.
	realpath?: (dir: string) => string;
}

export interface OtherPackageInjections {
	paths: string[];
	warnings: string[];
}

function entryFilterKeys(entry: unknown): string[] {
	if (entry === null || typeof entry !== "object") return [];
	const record = entry as Record<string, unknown>;
	const keys: string[] = [];
	if ("extensions" in record) keys.push("extensions");
	if ("autoload" in record) keys.push("autoload");
	return keys;
}

// Plans the `-e <dir>` flags a take-over must add for every OTHER settings
// package once `--no-extensions` drops normal settings-driven extension
// discovery. git-sourced packages are skipped (their install directory is
// not derivable without pi's own package manager) with a warning; object
// entries carrying `extensions`/`autoload` filters are still included, with
// a warning that the take-over cannot honour those filters (their skills,
// prompts, and themes still load through ordinary settings discovery, which
// --no-extensions does not affect).
export function otherPackageInjections(input: OtherPackageInjectionsInput): OtherPackageInjections {
	const paths: string[] = [];
	const warnings: string[] = [];
	const packages = parseSettingsPackages(input.settingsText);
	if (packages === undefined) return { paths, warnings };
	const isDirectory = input.isDirectory ?? (() => true);
	const realpath = input.realpath ?? ((dir: string) => dir);

	for (const entry of packages) {
		const source = entrySource(entry);
		if (source === undefined) continue;
		const kind = packageSourceKind(source);

		// Skip every gentle-pi entry unconditionally, not only the one
		// matching `skip`'s kind: settings can carry more than one gentle-pi
		// declaration (for example an npm:gentle-pi entry alongside the path
		// declaration actually being taken over), and re-injecting any of
		// them as an "other package" would double-load gentle-pi extensions.
		if (kind === "npm" && npmSourceDeclaresGentlePi(source)) continue;
		if (kind === "path") {
			const dir = resolvePath(input.agentDir, source);
			// Compared through realpath on BOTH sides (not the raw resolved
			// strings): skip.dir may already be a realpath itself
			// (bin/tomidev.mjs's --package-root take-over) or may not be
			// (a plain settings.json declaration), so only comparing one side
			// through realpath would break whichever case does not match that
			// assumption. Realpath'ing both keeps the exact-match case
			// (skip.dir derived from the very same source) trivially correct
			// while also recognising a settings entry that reaches the same
			// physical directory as skip through a symlink.
			if (input.skip.kind === "path" && realpath(dir) === realpath(input.skip.dir)) continue;
		}

		if (kind === "git") {
			warnings.push(
				`${LOG_PREFIX} skipping git-sourced package "${source}" during takeover (its install directory is not derivable without pi's own package manager).`,
			);
			continue;
		}

		const filters = entryFilterKeys(entry);
		if (filters.length > 0) {
			warnings.push(
				`${LOG_PREFIX} package "${source}" has ${filters.join("/")} filters that this takeover cannot honour for extensions; its skills, prompts, and themes still load through settings discovery.`,
			);
		}

		const dir = kind === "npm" ? join(input.agentDir, "npm", "node_modules", npmPackageName(source)) : resolvePath(input.agentDir, source);
		if (!isDirectory(dir)) {
			warnings.push(`${LOG_PREFIX} skipping declared package "${source}": ${dir} is not a directory`);
			continue;
		}
		paths.push(dir);
	}
	return { paths, warnings };
}

// --- loose extension discovery ----------------------------------------------

export interface LooseExtensionFsEntry {
	name: string;
	isFile: boolean;
	isDirectory: boolean;
}

export interface LooseExtensionFs {
	// Lists dir's direct children with cheap type info per entry. A throwing
	// readdir (missing or unreadable dir) is treated the same as an empty
	// directory by discoverLooseExtensionEntries.
	readdir: (dir: string) => LooseExtensionFsEntry[];
	// Existence check used only for a child subdirectory's index.ts/index.js.
	exists: (path: string) => boolean;
}

// scripts/build-runtime-modules.mjs rewrites every occurrence of a dot, the
// letters ts, and an immediately following closing quote (single or double)
// to end in mjs instead, when it generates runtime/gentle-shell-launcher.mjs
// — a plain `.replace(/\.ts(["'])/g, ...)` that cannot tell an import
// specifier from an ordinary string literal. Any other string ending the
// same way — a dot, the letters ts, and a closing quote right after — would
// get silently corrupted into the mjs form in the generated runtime module,
// so the three constants below are built by concatenation instead of
// written as literals that would trigger the same rewrite.
const TS_EXTENSION = `.t${"s"}`;
const INDEX_TS_FILENAME = `index${TS_EXTENSION}`;
const DECLARATION_FILE_SUFFIX = `.d${TS_EXTENSION}`;
const LOOSE_EXTENSION_FILE_PATTERN = /\.(?:ts|js|mjs)$/;

function isLooseExtensionFile(name: string): boolean {
	if (name.startsWith(".")) return false;
	if (name.endsWith(DECLARATION_FILE_SUFFIX)) return false;
	return LOOSE_EXTENSION_FILE_PATTERN.test(name);
}

// Mirrors pi's own discoverExtensionsInDir (packages/coding-agent/src/core/
// extensions/loader.ts): direct *.ts/*.js/*.mjs files, plus <subdir>/index.ts
// (falling back to <subdir>/index.js) for a child directory that has one. No
// recursion beyond that one level, matching pi's own rule that a more complex
// nested package must use a package.json manifest instead.
//
// Unlike pi's own scan, hidden entries (dotfiles, and hidden subdirectories)
// and *.d.ts files are deliberately excluded here: pi's `-e <file>` flag hands
// the path straight to its module loader with no directory-discovery pass of
// its own (see buildPiInvocation's takeOver branch), so a hidden file or a
// type-only declaration file was never a runnable extension and would only
// surface a confusing "Cannot find module"/empty-module error once injected.
//
// Returns already-resolved absolute file paths, sorted by name so the result
// (and therefore -e ordering) does not depend on the host filesystem's
// unspecified readdir order.
export function discoverLooseExtensionEntries(dir: string, fs: LooseExtensionFs): string[] {
	let entries: LooseExtensionFsEntry[];
	try {
		entries = fs.readdir(dir);
	} catch {
		return [];
	}

	const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
	const discovered: string[] = [];

	for (const entry of sorted) {
		if (entry.name.startsWith(".")) continue;

		if (entry.isFile) {
			if (isLooseExtensionFile(entry.name)) discovered.push(join(dir, entry.name));
			continue;
		}

		if (!entry.isDirectory) continue;
		const childDir = join(dir, entry.name);
		const indexTs = join(childDir, INDEX_TS_FILENAME);
		const indexJs = join(childDir, "index.js");
		if (fs.exists(indexTs)) discovered.push(indexTs);
		else if (fs.exists(indexJs)) discovered.push(indexJs);
	}

	return discovered;
}

// --- pi invocation builder ---------------------------------------------------

export interface BuildPiInvocationInput {
	runtime: PiRuntime;
	home: ResolvedHome;
	packageRoot: string;
	declaration: GentlePiDeclaration | undefined;
	// True when the target settings already declare a *different* gentle-pi
	// than this launcher's own packageRoot (or --package-root forces it):
	// the launcher takes over the pi invocation instead of deferring to the
	// declared package.
	takeOver: boolean;
	// Directories for every OTHER settings package, from otherPackageInjections.
	// Only consulted when takeOver is true.
	otherPackagePaths: string[];
	// Already-resolved loose extension FILE paths (never directories) that
	// normal pi discovery would otherwise have picked up from
	// <agentDir>/extensions and the project-local <cwd>/.pi/extensions before
	// --no-extensions drops that discovery — see discoverLooseExtensionEntries.
	// Only consulted when takeOver is true. The caller resolves the actual
	// file list per candidate directory (or, when a candidate directory is
	// itself a self-contained extension — its own index.ts/index.js, or a
	// pi package manifest at its root — passes that directory through
	// unchanged instead, since pi's own module loader resolves that case
	// directly).
	looseExtensionEntries?: string[];
	passthrough: string[];
	// Set when parseLauncherArgs recognised passthrough[0] as one of
	// PI_SUBCOMMANDS. pi dispatches install/remove/uninstall/update/list/
	// config/auth/mcp on argv[0] before its own flag parsing, so none of the
	// gentle-pi extension injection below may precede it.
	piSubcommand?: PiSubcommand;
	baseEnv: Record<string, string | undefined>;
	// Defaults to process.platform; decides whether env names ignore case.
	platform?: string;
	// A bundled launch: its gentle-pi keeps its config in the prefix, so Pi gets
	// no standalone config marker (standaloneConfigHome).
	bundled?: boolean;
	// The OS home behind userPiHome's conventional ~/.pi/agent fallback.
	homedir: string;
	// The directory pi is spawned in, which pi resolves a relative -e path
	// against. bin/tomidev.mjs spawns pi without a cwd, so this is the
	// launcher's own process.cwd().
	cwd: string;
}

export interface PiInvocation {
	command: string;
	args: string[];
	env: Record<string, string | undefined>;
}


// Four cases, checked in this order — `piSubcommand` first, then `takeOver`:
//   - piSubcommand: pi dispatches install/remove/uninstall/update/list/
//     config/auth/mcp on argv[0] before it even parses flags, so any injected
//     -e flag ahead of it stops pi from
//     recognising its subcommand at all — this is exactly the observed
//     2026-09-22 bug where `tomidev install npm:x` opened an
//     interactive pi session instead of running the package manager. No
//     injection of any kind (including a take-over's --no-extensions and
//     other-package/loose-extension -e flags) may precede it.
//   - takeOver: the target settings declare a *different* gentle-pi, or
//     --package-root forced a takeover regardless of any declaration. This
//     must win over the next two cases even when there is no declaration to
//     report, or the plain branch would silently drop --no-extensions and
//     the other-package injections while bin/tomidev.mjs still prints
//     the "taking over" message. `--no-extensions` drops normal
//     settings-driven extension discovery, so it is replaced by an explicit
//     `-e <dir>` for every OTHER settings package (skills/prompts/themes
//     for those packages still load through ordinary settings discovery,
//     which --no-extensions does not affect), then an explicit `-e <file>`
//     for every loose extension entry normal discovery would otherwise have
//     found under <agentDir>/extensions and the project-local
//     .pi/extensions, and finally this launcher's own packageRoot injected
//     last so it wins any conflict. Every -e path is injected at most once
//     (R3-001): a loose entry that duplicates an other-package path, or
//     repeats within looseExtensionEntries itself, is skipped rather than
//     loaded twice.
//   - Not takeOver, no declaration: inject this launcher's own packageRoot
//     once via -e; Pi discovers its extensions, skills, prompts and themes,
//     exactly as when nothing else in settings loads gentle-pi.
//   - Not takeOver, with a declaration: no injection at all — the target
//     settings already load a gentle-pi the launcher accepts as-is (the
//     `--link` case with a pi-managed install matching this launcher).
//
// The two injecting cases also export CHILD_PACKAGE_INJECTION_ENV (#1690) so
// the subagent runner can give delegated children the same package. It holds
// only the launcher's own computed -e set; passthrough -e flags (the managed
// herdr extension, or one the user typed) are not part of it. Every other case
// removes an inherited value, so a nested launch never leaks a stale signal.
export function buildPiInvocation(input: BuildPiInvocationInput): PiInvocation {
	const args = [...input.runtime.args];
	let childInjection: ChildPackageInjection | undefined;

	if (input.piSubcommand !== undefined) {
		// No injection at all: pi must see the bare subcommand as argv[0].
	} else if (input.takeOver) {
		args.push("--no-extensions");
		const injected = new Set<string>();
		for (const otherPath of input.otherPackagePaths) {
			if (injected.has(otherPath)) continue;
			injected.add(otherPath);
			args.push("-e", otherPath);
		}
		for (const entry of input.looseExtensionEntries ?? []) {
			if (injected.has(entry)) continue;
			injected.add(entry);
			args.push("-e", entry);
		}
		// R3-003: the launcher's own package root must also be checked
		// against the dedupe set instead of being appended unconditionally,
		// or a settings package/loose entry that resolves to the same
		// directory as --package-root would be injected twice.
		if (!injected.has(input.packageRoot)) {
			injected.add(input.packageRoot);
			args.push("-e", input.packageRoot);
		}
		// The argv dedupe above compares raw strings; the signal dedupes again
		// after absolutizing, so a relative and an absolute spelling of the same
		// file appear once, in first-occurrence order.
		const signalPaths = new Set([...injected].map((path) => absoluteExtensionPath(path, input.cwd)));
		childInjection = { noExtensions: true, extensionPaths: [...signalPaths] };
	} else if (input.declaration === undefined) {
		args.push("-e", input.packageRoot);
		childInjection = { noExtensions: false, extensionPaths: [absoluteExtensionPath(input.packageRoot, input.cwd)] };
	}

	args.push(...input.passthrough);

	const env: Record<string, string | undefined> = {
		...input.baseEnv,
		...nonInteractiveGitEnv(input.baseEnv, input.platform),
		PI_CODING_AGENT_DIR: input.home.dir,
		PI_PROGRAM_STATUS_APP: BRAND_NAME,
		[ENV_AGENT_HOME]: input.home.dir,
		[USER_PI_HOME_ENV]: userPiHome(input.baseEnv, input.homedir),
	};
	// #2201: only the standalone isolated home gets its own config folder; any
	// other launch removes an inherited marker, so a nested `--link` launch from
	// an isolated session reads ~/.pi/gentle-ai again.
	const configHome = input.bundled === true ? undefined : standaloneConfigHome(input.home);
	if (configHome === undefined) delete env[TOMIDEV_SHELL_CONFIG_HOME_ENV];
	else env[TOMIDEV_SHELL_CONFIG_HOME_ENV] = configHome;
	if (childInjection === undefined) delete env[CHILD_PACKAGE_INJECTION_ENV];
	else env[CHILD_PACKAGE_INJECTION_ENV] = encodeChildPackageInjection(childInjection);
	dropUndefinedCaseVariants(env, input.platform);

	return { command: input.runtime.command, args, env };
}

// pi resolves a relative -e path against its spawn cwd. Children may run
// elsewhere, so the signal carries the same file as an absolute path. Loose
// entries can be relative when the isolated or linked home comes from a
// relative env value.
function absoluteExtensionPath(path: string, cwd: string): string {
	return isAbsolute(path) ? path : resolvePath(cwd, path);
}

// --- spawn planning ------------------------------------------------------------

// R3-001: `findOnPath` can resolve a PATHEXT candidate such as a .CMD or .BAT
// shim on win32 (exactly how an npm-installed `pi` lands on PATH), and a
// TOMIDEV_PI override can point at one too. Current Node releases refuse
// to spawn a batch file directly without `shell: true` (EINVAL), so both the
// version probe and the real launch route a batch shim through cmd.exe as one
// quoted command line instead of spawning it directly.
const CMD_EXE_SPECIAL_CHARS = /[\s"&|<>^%()]/;

// cmd.exe quoting is deliberately simple, not a full cmd.exe parser: wrap a
// token in double quotes when it is empty or contains whitespace or any of
// `&|<>^%()`. A token with an inner `"` cannot be represented: cmd.exe has no
// backslash escape, so `\"` still ends the quoted section and the rest of the
// token is parsed as command syntax (`x" & whoami & rem "` would run
// `whoami`). Doubling the quote is not reliable either, so such a token is
// refused instead of producing a command line it cannot protect.
export function quoteForCmdExe(token: string): string {
	if (token.includes('"')) {
		throw new Error("cannot pass an argument containing a double quote through cmd.exe: it would end the quoted argument and let the rest run as a command");
	}
	if (token.length > 0 && !CMD_EXE_SPECIAL_CHARS.test(token)) return token;
	return `"${token}"`;
}

const POSIX_SHELL_SPECIAL_CHARS = /[\s"'`\\$&|;<>(){}*?[\]!#~]/;

// POSIX/bash single-quote shell quoting for a copy-pasteable command
// bin/tomidev.mjs prints to stderr (e.g. the setup remediation
// command): wraps a token in single quotes when it is empty or contains
// whitespace or a shell metacharacter, escaping an embedded single quote as
// `'\''` (close quote, escaped literal quote, reopen quote) — inside single
// quotes nothing else needs escaping, unlike cmd.exe's `"`-based quoting
// (quoteForCmdExe above).
export function shellQuote(value: string): string {
	if (value.length > 0 && !POSIX_SHELL_SPECIAL_CHARS.test(value)) return value;
	return `'${value.replace(/'/g, "'\\''")}'`;
}

export interface PlanSpawnInput {
	command: string;
	args: string[];
	platform: NodeJS.Platform;
}

export interface SpawnPlan {
	command: string;
	args: string[];
	shell: boolean;
}

export function planSpawn(input: PlanSpawnInput): SpawnPlan {
	const { command, args, platform } = input;
	if (platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
		return { command: [command, ...args].map(quoteForCmdExe).join(" "), args: [], shell: true };
	}
	return { command, args, shell: false };
}

// --- JSON field restore --------------------------------------------------

// Detects the indentation unit and trailing-newline presence of a JSON text,
// so restoreJsonField below can re-serialize as close to the original
// formatting as practical instead of imposing its own. `indent` is
// `undefined` for compact (no-whitespace) JSON, matching what
// `JSON.stringify(value)` (no third argument) produces.
export function detectJsonFormatting(text: string): { indent: string | undefined; trailingNewline: boolean } {
	const match = text.match(/\{\r?\n([ \t]+)/);
	return { indent: match ? match[1] : undefined, trailingNewline: text.endsWith("\n") };
}

function jsonValuesEqual(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

// Pure JSON merge: restores `field` in `currentText` back to whatever it was
// in `originalText`, keeping every other field exactly as `currentText` left
// it, and formatting the result to match `originalText`'s indentation and
// trailing newline. Used by bin/tomidev.mjs's setup flow to restore
// `managed_asset_digest` in the user's shared `~/.gentle-ai/state.json` after
// the pinned gentle-ai spawn rewrites it (the same shared-file problem
// persona.json has — see sharedPersonaPath/snapshotFile/restoreFile in
// bin/tomidev.mjs — but state.json also carries fields the pinned
// gentle-ai is supposed to update, like installed_agents, so this restores
// only the one field instead of the whole file).
//
// Returns the new text, or `undefined` when either text fails to parse as a
// JSON object, or the field's presence and value are already identical on
// both sides (nothing to restore). Never called by the caller when
// `originalText` comes from a file that did not exist before the spawn —
// there is nothing to restore a nonexistent file back to.
export function restoreJsonField(originalText: string, currentText: string, field: string): string | undefined {
	let originalValue: unknown;
	let currentValue: unknown;
	try {
		originalValue = JSON.parse(originalText);
		currentValue = JSON.parse(currentText);
	} catch {
		return undefined;
	}
	if (
		typeof originalValue !== "object" ||
		originalValue === null ||
		Array.isArray(originalValue) ||
		typeof currentValue !== "object" ||
		currentValue === null ||
		Array.isArray(currentValue)
	) {
		return undefined;
	}
	const originalObj = originalValue as Record<string, unknown>;
	const currentObj = currentValue as Record<string, unknown>;
	const hadField = Object.prototype.hasOwnProperty.call(originalObj, field);
	const hasFieldNow = Object.prototype.hasOwnProperty.call(currentObj, field);
	const unchanged = hadField === hasFieldNow && (!hadField || jsonValuesEqual(originalObj[field], currentObj[field]));
	if (unchanged) return undefined;

	let restored: Record<string, unknown>;
	if (hadField) {
		restored = { ...currentObj, [field]: originalObj[field] };
	} else {
		restored = { ...currentObj };
		delete restored[field];
	}

	const { indent, trailingNewline } = detectJsonFormatting(originalText);
	const serialized = JSON.stringify(restored, null, indent);
	return trailingNewline ? `${serialized}\n` : serialized;
}

// Pure JSON merge: forces `field` in `currentText` to `value`, but only when
// `originalText` (the state from before whatever wrote `currentText`) did not
// declare that field at all — never overriding a value the original already
// had, in either direction. Keeps every other field exactly as `currentText`
// left it, and formats the result to match `currentText`'s own indentation
// and trailing newline (unlike restoreJsonField above, which matches the
// *original*'s formatting — here `currentText` is what the other writer just
// produced, so its own convention is respected instead of imposed on).
// Used by bin/tomidev.mjs's setup flow so a home gentle-shell provisions
// ends up with the maintainer's default theme unless the home (or the user)
// already had an opinion about it, even when gentle-ai's own managed install
// writes a *different* default theme into settings.json.
//
// Returns the new text, or `undefined` when either text fails to parse as a
// JSON object, the original text already declared `field` (nothing to
// force), or the current value already equals `value` (nothing to change).
export function forceJsonFieldIfAbsentInOriginal(originalText: string, currentText: string, field: string, value: unknown): string | undefined {
	let originalValue: unknown;
	let currentValue: unknown;
	try {
		originalValue = JSON.parse(originalText);
		currentValue = JSON.parse(currentText);
	} catch {
		return undefined;
	}
	if (typeof originalValue !== "object" || originalValue === null || Array.isArray(originalValue)) return undefined;
	if (typeof currentValue !== "object" || currentValue === null || Array.isArray(currentValue)) return undefined;
	const originalObj = originalValue as Record<string, unknown>;
	const currentObj = currentValue as Record<string, unknown>;
	if (Object.prototype.hasOwnProperty.call(originalObj, field)) return undefined;
	if (jsonValuesEqual(currentObj[field], value)) return undefined;

	const forced = { ...currentObj, [field]: value };
	const { indent, trailingNewline } = detectJsonFormatting(currentText);
	const serialized = JSON.stringify(forced, null, indent);
	return trailingNewline ? `${serialized}\n` : serialized;
}

// --- reporting ---------------------------------------------------------------

export interface DescribeVersionInput {
	gentlePiVersion: string;
	piVersion: string | undefined;
	home: ResolvedHome;
}

export function describeVersion(input: DescribeVersionInput): string {
	return [
		`tomidev ${input.gentlePiVersion}`,
		`pi ${input.piVersion ?? "not found"}`,
		`home ${input.home.mode} ${input.home.dir}`,
	].join("\n");
}

// `--version --json`: one `tomidev.version/v1` JSON line with the same facts
// as describeVersion; `pi` is null when no Pi version was found.
export function describeVersionJson(input: DescribeVersionInput): string {
	return JSON.stringify({
		schema: brandSchema("version", 1),
		tomidev: input.gentlePiVersion,
		pi: input.piVersion ?? null,
		home: { mode: input.home.mode, dir: input.home.dir },
	});
}

export function helpText(): string {
	return [
		"Usage: tomidev [options] [-- pi-args...]",
		"       tomidev home [link|isolated|<path>]",
		"       tomidev [home selectors] home import-pi [--dry-run]",
		"       tomidev [home selectors] setup [--dry-run]",
		"       tomidev [home selectors] setup --check [--json]",
		"       tomidev upgrade [--channel release|main]",
		"       tomidev upgrade --rollback",
		"       tomidev memory migrate --confirm-quiescent",
		"       tomidev self-uninstall [--dry-run] [--yes] [--include-shared]",
		"",
		"Opens pi with the Tomidev Shell package loaded, without touching your",
		"vanilla pi installation.",
		"",
		"Options:",
		"  --link           Use your existing pi agent home (never edits its settings.json).",
		"  --isolated       Use the dedicated ~/.tomidev/agent home (default), with its own",
		"                   settings in ~/.tomidev/gentle-ai (copied once from ~/.pi/gentle-ai).",
		"                   The first launch on this home copies your ~/.gentle-shell data once (old folder kept).",
		"  --home <path>    Use a custom agent home directory.",
		"  --package-root <dir>  Force this directory as the tomidev package to load, taking over",
		"                        from any conflicting package the target settings.json already declares.",
		"  --help, -h       Show this help text.",
		"  --version        Show tomidev, pi, and home version information.",
		"                   --version --json prints one JSON line instead (tomidev.version/v1).",
		"",
		"Commands:",
		"  home             Print or persist the effective home mode (link, isolated, or a path).",
		"  home import-pi   Copy your pi sign-ins (auth.json) and MCP servers (mcp.json) into the",
		"                   resolved separate home, plus your default provider, model and thinking",
		"                   level when it has none. Never overwrites a file or setting, never copies",
		"                   packages, extensions or caches, and never changes your pi home.",
		"                   --dry-run only shows the plan. Refuses --link (nothing to import).",
		"  setup            Install missing gentle-engram, pi-web-access, pi-btw, pi-antigravity, pi-cursor-sdk and pi-claude-bridge via the resolved Pi.",
		"                   Skips declared companions at any version; removes conflicting rpiv and",
		"                   the legacy npm:gentle-pi package. Does not require gentle-ai.",
		"                   Preserves personas, shared Gentle AI state and background-subagent policy.",
		"                   Owned homes refresh on setup-version or launcher-version changes.",
		"                   Automatic failures warn and continue; manual setup returns the failure status.",
		"                   --dry-run prints the plan without writing or running package commands.",
		"                   Accepts --link, --isolated or --home <dir> before it. MCP stays enabled.",
		"                   Warns if configured MCP servers remain disabled; never re-enables them.",
		"                   --check only reports whether the resolved home needs setup and why",
		"                   (exit 0 set up, 1 needs setup, 3 unreadable), writing nothing;",
		"                   --json prints one JSON line instead (tomidev.setup-check/v1).",
		"  upgrade          Update Tomidev Shell along its channel: the latest release, or the latest",
		"                   main commit of tomidev from its fork (packed locally with pnpm; no Go).",
		"                   --channel switches the channel first. A bundled install (the web",
		"                   installer's own Node, pnpm and Pi) follows the release channel only:",
		"                   it installs the new version beside the current one, verifies it, then",
		"                   switches; --rollback switches back to the previous kept version.",
		`                   Release discovery: GitHub ${SOURCE_REPOSITORY}/releases/latest,`,
		`                   stable vX.Y.Z tags only; installs ${GIT_SOURCE}#vX.Y.Z.`,
		"                   No tomidev npm registry lookup; network failure leaves the install unchanged.",
		"  memory migrate   Explicit bundled-store recovery using the verified core's migrate-copy.",
		"                   Requires --confirm-quiescent: stop ALL Engram clients first. Keeps the",
		"                   original directory as a backup; never runs automatically on upgrade.",
		"                   Requires a bundled core release supporting migrate-copy; older cores",
		"                   fail closed without changing the source or its provenance.",
		"  self-uninstall   Remove Tomidev Shell: its own data, the isolated home and the tomidev",
		"                   package, with its settings in ~/.tomidev/gentle-ai. Shows the plan",
		"                   first and asks before removing (--yes skips the question). The shared",
		"                   ~/.pi/gentle-ai configuration is kept unless",
		"                   you accept or pass --include-shared; --dry-run only shows the plan.",
		"                   Never touches your pi home or custom --home homes.",
		"",
		"Managing packages:",
		"  tomidev install npm:<pkg>   Run pi's own 'install' against the resolved home.",
		"  tomidev remove <source>     Run pi's own 'remove' against the resolved home.",
		"  tomidev list                Run pi's own 'list' against the resolved home.",
		"  tomidev update [target]     Update Pi through its supported owner, or packages in the resolved home.",
		"                                   In a bundled install 'update' installs the newest stable Pi",
		"                                   without the release's verified lockfile; --latest is an alias.",
		"                                   --all also updates extensions; explicit package pins remain pinned.",
		"                                   --force is not supported for managed Pi self updates.",
		"  tomidev config              Run pi's own 'config' against the resolved home.",
		"  tomidev auth <command>      Run pi's own 'auth' against the resolved home.",
		"  tomidev mcp <command>       Run pi's own 'mcp' (add, list, login, logout) against the",
		"                                   resolved home, e.g. tomidev mcp add <name> -- <command>.",
		"                                   'mcp list --json' is Pi's own JSON listing.",
		"  'tomidev uninstall <source>' is pi's own alias for 'remove'; to remove Tomidev",
		"  Shell itself, use 'tomidev self-uninstall'.",
		"  These run pi's own commands, forwarded verbatim, against the --isolated home",
		"  (or your own pi home with --link). Running 'tomidev install npm:tomidev'",
		"  inside the isolated home is unnecessary: tomidev already loads the",
		"  package itself.",
		"",
		"Shell updates:",
		"  Startup never checks for releases or prompts to update.",
		"  Run 'tomidev upgrade' explicitly when you want to update Shell.",
		"",
		"Environment variables:",
		"  TOMIDEV_PI       Path to the pi executable to run.",
		"  TOMIDEV_HOME     Directory for the isolated home (default: ~/.tomidev/agent);",
		"                        inside a .tomidev folder, its settings live in the gentle-ai",
		"                        folder next to it; elsewhere they stay in ~/.pi/gentle-ai.",
		"  TOMIDEV_CONFIG_HOME Tomidev Shell settings folder for every home, overriding the above.",
		"  PI_CODING_AGENT_DIR   Directory for the --link home, shared with pi itself.",
		"",
		"Every other argument is forwarded to pi unchanged.",
	].join("\n");
}
