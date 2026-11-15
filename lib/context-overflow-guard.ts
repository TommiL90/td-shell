import type { ExtensionAPI, ExtensionContext, InputEvent, InputEventResult } from "@earendil-works/pi-coding-agent";

/**
 * Context overflow guard. After a switch to a model whose window is smaller
 * than the conversation (300k tokens into a 200k window), Pi's compaction
 * summarizes with that same model in one request, so it cannot recover on its
 * own. A human prompt is held instead of being sent: in the interactive TUI the
 * user can compact with the model the context still fits (the previous one),
 * switch back and resend the prompt; elsewhere the prompt is held with the
 * manual steps. Commands (`/compact`, `/model`), `!` shell input and
 * extension-sent messages always pass, so the user can always recover by hand.
 */

interface ModelLike {
	provider: string;
	id: string;
	contextWindow?: number;
}

export interface ContextOverflow {
	tokens: number;
	contextWindow: number;
}

export interface ContextOverflowGuardDeps {
	/** Runs the recovery after the input handler returned; defaults to a macrotask. */
	defer?: (run: () => void) => void;
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const label = (model: ModelLike) => `${model.provider}/${model.id}`;
const same = (left: ModelLike | undefined, right: ModelLike | undefined) =>
	!!left && !!right && left.provider === right.provider && left.id === right.id;

/** The active model's usage when the context no longer fits its window; unknown tokens never count. */
export function contextOverflow(ctx: Pick<ExtensionContext, "getContextUsage">): ContextOverflow | undefined {
	let usage: ReturnType<ExtensionContext["getContextUsage"]>;
	try { usage = ctx.getContextUsage?.(); } catch { return undefined; }
	if (!usage || typeof usage.tokens !== "number" || !positive(usage.contextWindow)) return undefined;
	return usage.tokens >= usage.contextWindow ? { tokens: usage.tokens, contextWindow: usage.contextWindow } : undefined;
}

/** Only human prompts are held: commands, `!` shell input and extension messages pass. */
export function heldInput(event: Pick<InputEvent, "source" | "text">): boolean {
	const text = event.text.trim();
	return event.source !== "extension" && text !== "" && !text.startsWith("/") && !text.startsWith("!");
}

function overflowLine(overflow: ContextOverflow, model: ModelLike | undefined): string {
	const name = model ? ` ${label(model)}` : " this model";
	return `The context (${count(overflow.tokens)} tokens) does not fit${name} (${count(overflow.contextWindow)}-token window), so your message was not sent.`;
}

/** The manual steps: compact with a model the context fits, or start a new session. */
export function manualOverflowSteps(overflow: ContextOverflow, model: ModelLike | undefined, previous: ModelLike | undefined): string {
	const steps = previous
		? `Switch back to ${label(previous)} with /model, run /compact, then switch again and resend it.`
		: "Switch with /model to a model with a larger window, run /compact, then switch again and resend it, or start a new session.";
	return `${overflowLine(overflow, model)} Pi would summarize with this model and fail. ${steps}`;
}

function notify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "warning"): void {
	try { ctx.ui.notify(message, level); } catch { /* Headless or stale UI: the held prompt stays held. */ }
}

function resendContent(event: InputEvent): Parameters<ExtensionAPI["sendUserMessage"]>[0] {
	return event.images?.length ? [{ type: "text", text: event.text }, ...event.images] : event.text;
}

export function registerContextOverflowGuard(pi: ExtensionAPI, deps: ContextOverflowGuardDeps = {}): void {
	const defer = deps.defer ?? ((run: () => void) => { setTimeout(run, 0); });
	// The model the conversation lived in before the current one: the switch that made it overflow.
	let previous: ModelLike | undefined;
	let recovering = false;

	pi.on("session_start", () => { previous = undefined; });
	pi.on("model_select", (event) => {
		if (recovering) return;
		if (event.previousModel && !same(event.previousModel, event.model)) previous = event.previousModel;
	});

	async function recover(ctx: ExtensionContext, event: InputEvent, overflow: ContextOverflow, target: ModelLike, fallback: ModelLike): Promise<void> {
		let accepted = false;
		try {
			accepted = await ctx.ui.confirm("Context does not fit this model",
				`${overflowLine(overflow, target)} Compact with ${label(fallback)}, switch back to ${label(target)} and resend it?`);
		} catch { accepted = false; }
		if (!accepted) { notify(ctx, manualOverflowSteps(overflow, target, fallback)); return; }
		if (!ctx.isIdle()) { notify(ctx, `${overflowLine(overflow, target)} Wait for the current run to finish, then send it again.`); return; }
		recovering = true;
		try {
			if (!await pi.setModel(fallback as never)) {
				notify(ctx, `Could not switch to ${label(fallback)} (its provider has no credentials). ${manualOverflowSteps(overflow, target, undefined)}`, "error");
				return;
			}
			const compacted = await new Promise<boolean>((resolve) => {
				try { ctx.compact({ onComplete: () => resolve(true), onError: () => resolve(false) }); } catch { resolve(false); }
			});
			// Always return to the user's choice, even when compaction failed.
			const back = await pi.setModel(target as never).catch(() => false);
			if (!compacted) {
				notify(ctx, `Compaction with ${label(fallback)} failed, so your message was not sent. ${manualOverflowSteps(overflow, target, fallback)}`, "error");
				return;
			}
			if (!back) {
				notify(ctx, `Compacted with ${label(fallback)}, but could not switch back to ${label(target)}, so your message was not sent. Switch with /model and resend it.`, "error");
				return;
			}
			notify(ctx, `Compacted with ${label(fallback)}; resending your message to ${label(target)}.`, "info");
			pi.sendUserMessage(resendContent(event));
		} catch {
			notify(ctx, `Recovery failed, so your message was not sent. ${manualOverflowSteps(overflow, target, fallback)}`, "error");
		} finally {
			recovering = false;
		}
	}

	pi.on("input", (event, ctx): InputEventResult => {
		if (!heldInput(event)) return { action: "continue" };
		if (recovering) {
			notify(ctx, "Compacting the context for the model switch; send your message again when it finishes.");
			return { action: "handled" };
		}
		const target = ctx.model;
		const overflow = target ? contextOverflow(ctx) : undefined;
		if (!target || !overflow) return { action: "continue" };
		// The previous model can recover only when the conversation still fits its window.
		const fallback = previous && !same(previous, target) && positive(previous.contextWindow) && overflow.tokens < previous.contextWindow
			? previous : undefined;
		if (!fallback || !ctx.hasUI || ctx.mode !== "tui") {
			notify(ctx, manualOverflowSteps(overflow, target, fallback));
			return { action: "handled" };
		}
		defer(() => { void recover(ctx, event, overflow, target, fallback); });
		return { action: "handled" };
	});
}
