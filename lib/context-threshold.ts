/**
 * High-context warning threshold. The warning asks the user to compact while
 * there is still room, so it must fire before Pi's own automatic compaction,
 * which starts once `contextTokens > contextWindow - reserveTokens`. A fixed
 * percentage cannot do that: with Pi's default 16,384-token reserve a 200k
 * window auto-compacts near 92%. The threshold is therefore the earlier of
 * CONTEXT_HIGH_PERCENT and a margin before Pi's trigger. The latch lives
 * outside the notification and visual stores so both warnings share one episode.
 */
export const CONTEXT_HIGH_PERCENT = 95;
/** Pi's built-in `compaction.reserveTokens` default. */
export const PI_DEFAULT_RESERVE_TOKENS = 16_384;
/** Warn this many tokens before Pi's trigger, at most 10% of it so small windows keep a usable threshold. */
export const CONTEXT_HIGH_MARGIN_TOKENS = 16_384;

/** The effective Pi auto-compaction settings for the active model. */
export interface AutoCompactionSettings {
	enabled: boolean;
	reserveTokens: number;
}

export const DEFAULT_AUTO_COMPACTION: AutoCompactionSettings = Object.freeze({ enabled: true, reserveTokens: PI_DEFAULT_RESERVE_TOKENS });

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Tokens at which Pi auto-compacts, or null when it is disabled or the reserve leaves no room. */
function autoCompactTokens(contextWindow: number, compaction: AutoCompactionSettings): number | null {
	if (!compaction.enabled || !Number.isFinite(compaction.reserveTokens) || compaction.reserveTokens < 0) return null;
	const trigger = contextWindow - compaction.reserveTokens;
	return trigger > 0 ? trigger : null;
}

/** Percent of the window at which Pi auto-compacts; null when it never does or the window is unknown. */
export function autoCompactPercent(contextWindow: number | null | undefined, compaction: AutoCompactionSettings = DEFAULT_AUTO_COMPACTION): number | null {
	if (!positive(contextWindow)) return null;
	const trigger = autoCompactTokens(contextWindow, compaction);
	return trigger === null ? null : (trigger / contextWindow) * 100;
}

/**
 * The warning threshold, in percent of the window: min(CONTEXT_HIGH_PERCENT,
 * Pi's trigger minus the margin). An unknown window, disabled auto-compaction
 * or a reserve that leaves no room fall back to CONTEXT_HIGH_PERCENT.
 */
export function contextHighPercent(contextWindow: number | null | undefined, compaction: AutoCompactionSettings = DEFAULT_AUTO_COMPACTION): number {
	if (!positive(contextWindow)) return CONTEXT_HIGH_PERCENT;
	const trigger = autoCompactTokens(contextWindow, compaction);
	if (trigger === null) return CONTEXT_HIGH_PERCENT;
	const margin = Math.min(CONTEXT_HIGH_MARGIN_TOKENS, Math.floor(trigger * 0.1));
	return Math.min(CONTEXT_HIGH_PERCENT, ((trigger - margin) / contextWindow) * 100);
}

const count = (value: number) => Math.round(value).toLocaleString("en-US");
const pct = (value: number) => `${Math.round(value)}%`;

/**
 * The visual warning. At or past 100% the context no longer fits the active
 * model (typically after switching to a smaller one); Pi summarizes with the
 * active model in one request, so its automatic compaction can fail there.
 */
export function contextHighNotice(percent: number, contextWindow: number | null | undefined, compaction: AutoCompactionSettings = DEFAULT_AUTO_COMPACTION): string {
	const window = positive(contextWindow) ? ` of the ${count(contextWindow)}-token window` : "";
	const head = `Context usage is at ${pct(percent)}${window}`;
	if (percent >= 100) {
		return `${head}: it no longer fits this model, so your next message will be held. Pi would summarize with this model and can fail; switch back to the previous model, run /compact, then switch again.`;
	}
	const auto = autoCompactPercent(contextWindow, compaction);
	if (auto !== null && percent >= auto) return `${head}: Pi compacts automatically before the next request (at ${pct(auto)}). Run /compact now to set its focus.`;
	const autoNote = auto === null ? "" : `; Pi auto-compacts at ${pct(auto)}`;
	return `${head} (warning at ${pct(contextHighPercent(contextWindow, compaction))}${autoNote}). Run /compact now to choose when it happens.`;
}

/**
 * One warning per high episode, plus one escalation when the context stops
 * fitting the window. `observe` returns true when usage first reaches the
 * threshold, and once more when it reaches 100% within the same episode (a
 * switch to a smaller model); a finite reading below the threshold rearms the
 * latch. An unknown reading (`null`, which Pi reports right after a successful
 * compaction until the next assistant response) preserves the latch so the same
 * episode cannot warn twice. A successful compaction or a new session calls
 * `rearm` explicitly; a canceled or failed compaction must not, because the
 * context was never reduced.
 */
export class ContextHighLatch {
	private level: 0 | 1 | 2 = 0;
	observe(percent: number | null | undefined, threshold: number = CONTEXT_HIGH_PERCENT): boolean {
		if (typeof percent !== "number" || !Number.isFinite(percent)) return false;
		if (percent < threshold) { this.level = 0; return false; }
		const level = percent >= 100 ? 2 : 1;
		if (level <= this.level) return false;
		this.level = level;
		return true;
	}
	rearm(): void { this.level = 0; }
}
