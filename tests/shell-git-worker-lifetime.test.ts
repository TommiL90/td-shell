import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

function install(shell: typeof import("../extensions/gentle-shell.ts").default, root: string, config: string, id: string) {
	const handlers = new Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>();
	const commands = new Map<string, (args: string, ctx: ExtensionContext) => Promise<void>>();
	let shown: string | undefined;
	const entries: unknown[] = [];
	const pi = {
		on: (key: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => handlers.set(key, [...(handlers.get(key) ?? []), handler]),
		events: { on: () => () => undefined, emit() {} },
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
		registerCommand: (name: string, command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) => { commands.set(name, command.handler); },
		registerTool() {}, registerShortcut() {}, registerMessageRenderer() {},
	} as unknown as ExtensionAPI;
	shell(pi, { TOMIDEV_CONFIG_HOME: config }, {
		devBinary: () => undefined,
		resolveWorktree: () => ({ root, commonDir: join(root, ".git") }),
	});
	const ctx = {
		mode: "rpc", hasUI: true, cwd: root,
		sessionManager: { getSessionId: () => id, getEntries: () => entries },
		ui: { setFooter() {}, getEditorComponent: () => ({}), setWorkingVisible() {}, setWidget() {}, notify() {},
			// Render the real Changes view once, then close it as Esc does.
			custom: (factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (value: null) => void) => { render(width: number): string[]; handleInput?(data: string): void }) => new Promise((resolve) => {
				const theme = { fg: (_role: string, text: string) => text, bg: (_role: string, text: string) => text, bold: (text: string) => text };
				const view = factory({ terminal: { rows: 40, columns: 140 }, requestRender() {} }, theme, {}, resolve);
				view.handleInput?.("\r");
				shown = view.render(140).join("\n");
				resolve(null);
			}),
		},
	} as unknown as ExtensionContext;
	return {
		async fire(event: string) { for (const handle of handlers.get(event) ?? []) await handle({}, ctx); },
		/** Opens Changes and returns what its view showed, or undefined when it never opened. */
		async open() {
			shown = undefined;
			await commands.get("td:changes")!("", ctx);
			return shown;
		},
	};
}

test("Git workers drain on shutdown, do not accumulate on reload, and restart lazily", { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "gentle-worker-reload-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const config = join(root, ".test-config");
	mkdirSync(config);
	const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args]);
	git("init", "-q", "--initial-branch=main");
	git("commit", "-q", "--allow-empty", "-m", "base");
	writeFileSync(join(root, "new.txt"), "hello\n");

	const workers = new Set<Worker>();
	let onPost: (() => void) | undefined;
	const post = Worker.prototype.postMessage;
	t.mock.method(Worker.prototype, "postMessage", function (this: Worker, ...args: Parameters<Worker["postMessage"]>) {
		workers.add(this);
		post.apply(this, args);
		onPost?.();
	});
	// Count actual Node worker handles used by the production Git runner. Node
	// resets threadId to -1 on exit, including for a worker that was unref'd.
	const live = () => [...workers].filter((worker) => worker.threadId !== -1).length;
	t.after(async () => { await Promise.all([...workers].filter((worker) => worker.threadId !== -1).map((worker) => worker.terminate())); });
	const shutdownCounts: number[] = [];
	for (let cycle = 0; cycle < 3; cycle++) {
		const { default: shell } = await import(`../extensions/gentle-shell.ts?git-worker-reload=${cycle}`) as typeof import("../extensions/gentle-shell.ts");
		const app = install(shell, root, config, `session-${cycle}`);
		const previous = workers.size;
		await app.fire("session_start");
		assert.equal(workers.size, previous, "startup is lazy");
		assert.match((await app.open()) ?? "", /new\.txt/);
		assert.equal(workers.size, previous + 1, "the real runner started one worker");
		await app.fire("session_shutdown");
		shutdownCounts.push(live());

		if (cycle === 2) {
			// Restart on the same factory, and take shutdown between posting a worktree
			// request and delivering its reply. The old scan must not start a new worker.
			await app.fire("session_start");
			assert.match((await app.open()) ?? "", /new\.txt/);
			const pending = Promise.withResolvers<void>();
			onPost = pending.resolve;
			const reading = app.open();
			await pending.promise;
			onPost = undefined;
			await app.fire("session_shutdown");
			assert.equal(await reading, undefined, "the in-flight scan settled without opening Changes for the closed session");
			shutdownCounts.push(live());
		}
	}
	assert.deepEqual(shutdownCounts, [0, 0, 0, 0], "no worker survived its session or accumulated across reloads");
});
