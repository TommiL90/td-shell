import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { contextOverflow, heldInput, manualOverflowSteps, registerContextOverflowGuard } from "../lib/context-overflow-guard.ts";

const BIG = { provider: "big", id: "wide", contextWindow: 500_000 };
const SMALL = { provider: "small", id: "narrow", contextWindow: 200_000 };

interface Options {
	tokens?: number | null; mode?: string; hasUI?: boolean; confirm?: boolean; idle?: boolean;
	setModelFails?: string; compactFails?: boolean;
}

function harness(options: Options = {}) {
	const handlers = new Map<string, (event: any, ctx: ExtensionContext) => unknown>();
	const calls: string[] = []; const notes: { message: string; level: string }[] = []; const sent: unknown[] = [];
	const deferred: (() => void)[] = [];
	let model: typeof BIG = SMALL;
	let tokens = options.tokens === undefined ? 300_000 : options.tokens;
	const pi = {
		on: (name: string, fn: any) => { handlers.set(name, fn); },
		setModel: async (next: typeof BIG) => {
			calls.push(`setModel ${next.provider}/${next.id}`);
			if (options.setModelFails === next.id) return false;
			const previousModel = model; model = next;
			await handlers.get("model_select")?.({ model: next, previousModel }, ctx);
			return true;
		},
		sendUserMessage: (content: unknown) => { calls.push("send"); sent.push(content); },
	} as unknown as ExtensionAPI;
	// SAFETY: the guard reads only these members of the context.
	const ctx = {
		get model() { return model; }, mode: options.mode ?? "tui", hasUI: options.hasUI ?? true,
		getContextUsage: () => ({ tokens, contextWindow: model.contextWindow, percent: tokens === null ? null : tokens / model.contextWindow * 100 }),
		isIdle: () => options.idle ?? true,
		compact: (opts: { onComplete?: () => void; onError?: (error: Error) => void }) => {
			calls.push("compact");
			if (options.compactFails) opts.onError?.(new Error("summary overflow"));
			else { tokens = null; opts.onComplete?.(); }
		},
		ui: {
			confirm: async (title: string) => { calls.push(`confirm ${title}`); return options.confirm ?? true; },
			notify: (message: string, level: string) => { notes.push({ message, level }); },
		},
	} as unknown as ExtensionContext;
	registerContextOverflowGuard(pi, { defer: (run) => { deferred.push(run); } });
	const settle = async () => { for (const run of deferred.splice(0)) run(); for (let i = 0; i < 20; i++) await Promise.resolve(); };
	return {
		calls, notes, sent,
		switchTo: async (next: typeof BIG, previous: typeof BIG | undefined) => { model = next; await handlers.get("model_select")!({ model: next, previousModel: previous }, ctx); },
		input: async (text: string, extra: object = {}) => {
			const result = await handlers.get("input")!({ type: "input", text, source: "interactive", ...extra }, ctx);
			await settle();
			return result;
		},
		sessionStart: () => handlers.get("session_start")!({ reason: "new" }, ctx),
	};
}

test("only a context at or past the window counts; unknown tokens never do", () => {
	const usage = (tokens: number | null, contextWindow = 200_000) => ({ getContextUsage: () => ({ tokens, contextWindow, percent: null }) });
	assert.equal(contextOverflow(usage(199_999)), undefined);
	assert.deepEqual(contextOverflow(usage(200_000)), { tokens: 200_000, contextWindow: 200_000 });
	assert.equal(contextOverflow(usage(null)), undefined);
	assert.equal(contextOverflow(usage(300_000, 0)), undefined);
	assert.equal(contextOverflow({ getContextUsage: () => { throw new Error("stale"); } } as never), undefined);
});

test("commands, shell input and extension messages are never held", () => {
	for (const text of ["/compact", " /model", "!git status", ""]) assert.equal(heldInput({ source: "interactive", text }), false, text);
	assert.equal(heldInput({ source: "extension", text: "wake up" }), false);
	assert.equal(heldInput({ source: "interactive", text: "continue" }), true);
	assert.equal(heldInput({ source: "rpc", text: "continue" }), true);
});

test("a prompt that fits passes untouched", async () => {
	const h = harness({ tokens: 150_000 });
	await h.switchTo(SMALL, BIG);
	assert.deepEqual(await h.input("continue"), { action: "continue" });
	assert.deepEqual(h.calls, []);
});

test("after switching 500k -> 200k at 60%, the prompt is held, compacted with the previous model and resent", async () => {
	const h = harness();
	await h.switchTo(SMALL, BIG);
	assert.deepEqual(await h.input("continue the refactor"), { action: "handled" });
	assert.deepEqual(h.calls, ["confirm Context does not fit this model", "setModel big/wide", "compact", "setModel small/narrow", "send"]);
	assert.deepEqual(h.sent, ["continue the refactor"]);
	assert.match(h.notes.at(-1)!.message, /Compacted with big\/wide; resending your message to small\/narrow\./);
	assert.deepEqual(await h.input("next"), { action: "continue" }, "after compaction the reading is unknown, so the prompt passes");
});

test("commands still pass while the context overflows, so /compact and /model keep working", async () => {
	const h = harness();
	await h.switchTo(SMALL, BIG);
	for (const text of ["/compact", "/model", "!ls"]) assert.deepEqual(await h.input(text), { action: "continue" }, text);
	assert.deepEqual(await h.input("hi", { source: "extension" }), { action: "continue" });
	assert.deepEqual(h.calls, []);
});

test("declining keeps the prompt held and names the manual steps", async () => {
	const h = harness({ confirm: false });
	await h.switchTo(SMALL, BIG);
	assert.deepEqual(await h.input("continue"), { action: "handled" });
	assert.deepEqual(h.calls, ["confirm Context does not fit this model"]);
	assert.equal(h.notes.at(-1)!.message,
		"The context (300,000 tokens) does not fit small/narrow (200,000-token window), so your message was not sent. Pi would summarize with this model and fail. " +
		"Switch back to big/wide with /model, run /compact, then switch again and resend it.");
});

test("without a previous model the context fits, the prompt is held with manual steps and no dialog", async () => {
	for (const previous of [undefined, { provider: "mid", id: "m", contextWindow: 250_000 }]) {
		const h = harness();
		await h.switchTo(SMALL, previous);
		assert.deepEqual(await h.input("continue"), { action: "handled" });
		assert.deepEqual(h.calls, [], JSON.stringify(previous));
		assert.match(h.notes.at(-1)!.message, /Switch with \/model to a model with a larger window, run \/compact.*or start a new session\.$/);
	}
	const fresh = harness();
	await fresh.switchTo(SMALL, BIG); fresh.sessionStart();
	await fresh.input("continue");
	assert.deepEqual(fresh.calls, [], "a new session forgets the previous model");
});

test("outside the TUI the prompt is only held, with the manual steps", async () => {
	for (const options of [{ mode: "rpc" }, { mode: "print", hasUI: false }]) {
		const h = harness(options);
		await h.switchTo(SMALL, BIG);
		assert.deepEqual(await h.input("continue", { source: "rpc" }), { action: "handled" });
		assert.deepEqual(h.calls, [], JSON.stringify(options));
		assert.match(h.notes.at(-1)!.message, /Switch back to big\/wide with \/model, run \/compact/);
	}
});

test("a failed compaction returns to the chosen model and does not resend", async () => {
	const h = harness({ compactFails: true });
	await h.switchTo(SMALL, BIG);
	await h.input("continue");
	assert.deepEqual(h.calls, ["confirm Context does not fit this model", "setModel big/wide", "compact", "setModel small/narrow"]);
	assert.deepEqual(h.sent, []);
	assert.equal(h.notes.at(-1)!.level, "error");
	assert.match(h.notes.at(-1)!.message, /^Compaction with big\/wide failed, so your message was not sent\./);
});

test("a previous model without credentials is never compacted with", async () => {
	const h = harness({ setModelFails: "wide" });
	await h.switchTo(SMALL, BIG);
	await h.input("continue");
	assert.deepEqual(h.calls, ["confirm Context does not fit this model", "setModel big/wide"]);
	assert.match(h.notes.at(-1)!.message, /^Could not switch to big\/wide \(its provider has no credentials\)\./);
});

test("a busy session is not compacted; images are resent with the text", async () => {
	const busy = harness({ idle: false });
	await busy.switchTo(SMALL, BIG);
	await busy.input("continue");
	assert.deepEqual(busy.calls, ["confirm Context does not fit this model"]);
	assert.match(busy.notes.at(-1)!.message, /Wait for the current run to finish/);
	const image = { type: "image", data: "AAAA", mimeType: "image/png" };
	const h = harness();
	await h.switchTo(SMALL, BIG);
	await h.input("look at this", { images: [image] });
	assert.deepEqual(h.sent, [[{ type: "text", text: "look at this" }, image]]);
});

test("the manual steps without a usable previous model suggest a larger window or a new session", () => {
	assert.equal(manualOverflowSteps({ tokens: 300_000, contextWindow: 200_000 }, SMALL, undefined),
		"The context (300,000 tokens) does not fit small/narrow (200,000-token window), so your message was not sent. Pi would summarize with this model and fail. " +
		"Switch with /model to a model with a larger window, run /compact, then switch again and resend it, or start a new session.");
});
