import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerContextOverflowGuard } from "../lib/context-overflow-guard.ts";

/** Holds a prompt whose context no longer fits the active model and offers to compact with the previous one. */
export default function contextOverflowGuard(pi: ExtensionAPI): void {
	registerContextOverflowGuard(pi);
}
