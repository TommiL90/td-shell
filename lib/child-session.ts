import { ENV_AGENTS_CHILD } from "./brand.ts";

// A delegated subagent runs as a `pi --mode rpc` child that the runner marks with
// TOMIDEV_AGENTS_CHILD=1 (lib/agents-runner.ts). It reports hasUI=true but has
// no terminal, so UI-only entrypoints use this to register nothing (gentle-shell#3386).
export function isChildSession(env: NodeJS.ProcessEnv = process.env): boolean {
	return env[ENV_AGENTS_CHILD] === "1";
}
