import { AsyncLocalStorage } from "node:async_hooks";
import { Config } from "../config/index.js";
import { brandApiBase } from "../config/brand.js";

const configStorage = new AsyncLocalStorage<Config>();
const toolStorage = new AsyncLocalStorage<string>();

/**
 * Where a tool call came from, logged by the app (`modal` in api_usage and
 * log_ai) together with the reason the model gave for the call.
 */
export interface CallOrigin {
	modal: string;
	toolContext?: string;
}
const callOriginStorage = new AsyncLocalStorage<CallOrigin>();

export function runWithCallOrigin<T>(origin: CallOrigin, fn: () => T): T {
	return callOriginStorage.run(origin, fn);
}

export function getCallOrigin(): CallOrigin {
	return callOriginStorage.getStore() ?? { modal: "mcp_server" };
}

/**
 * Per-invocation context: the session and the previous call's metrics in
 * it (see utils/callTracking.ts). Read by submit_workflow_feedback, which
 * embeds the metrics of the call it is rating into its report.
 */
export interface CallContext {
	sessionId: string;
	previousCall?: Record<string, unknown>;
	/** Set only for submit_workflow_feedback: this workflow's calls (callTracking.takeWorkflowCalls). */
	workflowCalls?: Record<string, unknown>[];
}
const callContextStorage = new AsyncLocalStorage<CallContext>();

export function runWithCallContext<T>(context: CallContext, fn: () => T): T {
	return callContextStorage.run(context, fn);
}

export function getCallContext(): CallContext | undefined {
	return callContextStorage.getStore();
}

export function runWithConfig<T>(config: Config, fn: () => T): T {
	return configStorage.run(config, fn);
}

export function runWithTool<T>(toolName: string, fn: () => T): T {
	return toolStorage.run(toolName, fn);
}

export function getCurrentTool(): string | undefined {
	return toolStorage.getStore();
}

export function getConfig(): Config {
	return (
		configStorage.getStore() ??
		(global as any).brandConfig ??
		{ apiKey: "", apiBase: brandApiBase() }
	);
}
