import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTEXT_HIGH_PERCENT, ContextHighLatch, autoCompactPercent, contextHighNotice, contextHighPercent } from "../lib/context-threshold.ts";

const near = (actual: number, expected: number, why = "") => assert.ok(Math.abs(actual - expected) < 0.01, `${why} ${actual} is not ~${expected}`.trim());

test("the warning threshold is the earlier of 95% and a margin before Pi's own compaction", () => {
	assert.equal(CONTEXT_HIGH_PERCENT, 95);
	// Pi's default reserve (16,384) auto-compacts at window - reserve; the warning leaves min(16,384, 10% of that) before it.
	for (const [window, warning, auto] of [
		[131_072, 78.75, 87.5],
		[200_000, 83.616, 91.808],
		[272_000, 87.953, 93.976],
		[500_000, 93.446, 96.723],
		[1_048_576, 95, 98.438],
	] as const) {
		near(contextHighPercent(window), warning);
		near(autoCompactPercent(window)!, auto);
		assert.ok(contextHighPercent(window) < autoCompactPercent(window)!, `${window}: the warning comes before Pi compacts`);
	}
});

test("Pi's effective compaction settings move the threshold; no usable trigger keeps the 95% cap", () => {
	near(contextHighPercent(200_000, { enabled: true, reserveTokens: 40_000 }), 72);
	assert.equal(contextHighPercent(200_000, { enabled: false, reserveTokens: 16_384 }), 95, "disabled auto-compaction");
	assert.equal(autoCompactPercent(200_000, { enabled: false, reserveTokens: 16_384 }), null);
	assert.equal(contextHighPercent(16_000), 95, "a reserve larger than the window leaves no trigger");
	for (const window of [undefined, null, 0, Number.NaN]) assert.equal(contextHighPercent(window), 95);
	near(contextHighPercent(32_768, { enabled: true, reserveTokens: 0 }), 90, "small windows keep a 10% margin");
});

test("the notice names the threshold and Pi's trigger, and tells a too-small model to compact with the previous one", () => {
	assert.equal(contextHighNotice(84, 200_000),
		"Context usage is at 84% of the 200,000-token window (warning at 84%; Pi auto-compacts at 92%). Run /compact now to choose when it happens.");
	assert.match(contextHighNotice(93, 200_000), /Pi compacts automatically before the next request \(at 92%\)/);
	assert.match(contextHighNotice(150, 200_000), /no longer fits this model.*switch back to the previous model, run \/compact, then switch again/);
	assert.doesNotMatch(contextHighNotice(96, 200_000, { enabled: false, reserveTokens: 16_384 }), /auto-compacts/);
});

test("warns exactly once when a reading reaches the threshold, then stays silent", () => {
	const latch = new ContextHighLatch();
	assert.equal(latch.observe(0), false);
	assert.equal(latch.observe(94.9), false);
	assert.equal(latch.observe(95), true, "the threshold is inclusive");
	for (const percent of [95, 96, 99]) assert.equal(latch.observe(percent), false, `same episode at ${percent}% must not warn again`);
	assert.equal(latch.observe(83, 84), false, "a caller-supplied threshold applies");
	assert.equal(latch.observe(84, 84), true);
});

test("a context that stops fitting the window escalates once within the episode", () => {
	const latch = new ContextHighLatch();
	assert.equal(latch.observe(96), true);
	assert.equal(latch.observe(150, 84), true, "switching to a smaller model past 100% warns again");
	assert.equal(latch.observe(160, 84), false);
	assert.equal(latch.observe(98, 84), false, "falling back under 100% stays in the same episode");
	const direct = new ContextHighLatch();
	assert.equal(direct.observe(120), true);
	assert.equal(direct.observe(130), false, "an episode that starts past 100% warns once");
});

test("unknown readings preserve the latch; a below-threshold reading rearms it", () => {
	const latch = new ContextHighLatch();
	assert.equal(latch.observe(96), true);
	assert.equal(latch.observe(null), false, "a null reading after compaction is not a rearm");
	assert.equal(latch.observe(undefined), false);
	assert.equal(latch.observe(97), false, "the same episode cannot warn twice across an unknown reading");
	assert.equal(latch.observe(80), false);
	assert.equal(latch.observe(96), true, "dropping below the threshold starts a new episode");
});

test("only an explicit rearm starts a new episode and non-finite readings never warn", () => {
	const latch = new ContextHighLatch();
	assert.equal(latch.observe(96), true);
	latch.rearm();
	assert.equal(latch.observe(96), true, "a successful compaction or new session rearms");
	assert.equal(latch.observe(96), false);
	for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) assert.equal(latch.observe(value), false);
});
