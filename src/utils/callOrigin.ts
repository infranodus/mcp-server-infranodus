import { runWithCallOrigin } from "../api/config-store.js";
import type { ServerVariant } from "../directory.js";

const MAX_CONTEXT_LENGTH = 2000;

/** The `modal` value that names the endpoint a call came through. */
export function modalFor(variant: ServerVariant, stdio: boolean): string {
	if (variant !== "default") return `mcp_server_${variant}`;
	return stdio ? "mcp_server_stdio" : "mcp_server";
}

/**
 * Run every tools/call of this server with its origin, so the API requests it
 * makes carry the endpoint and, with `includeContext`, the `context` argument
 * mcpcat adds to each tool. The argument has to be read here: it is not in the
 * tools' own schemas, so the SDK drops it before a handler runs. Call after the
 * tools are registered (that installs the tools/call handler).
 */
export function trackCallOrigin(
	server: object,
	{ modal, includeContext }: { modal: string; includeContext: boolean },
): void {
	// Same SDK internal mcpcat wraps; there is no public way to read a handler.
	const handlers = (server as any)._requestHandlers as Map<string, any>;
	const callTool = handlers?.get("tools/call");
	if (!callTool) return;
	handlers.set("tools/call", (request: any, extra: any) => {
		const context = request?.params?.arguments?.context;
		const toolContext =
			includeContext && typeof context === "string"
				? context.trim().slice(0, MAX_CONTEXT_LENGTH)
				: undefined;
		return runWithCallOrigin(
			{ modal, ...(toolContext && { toolContext }) },
			() => callTool(request, extra),
		);
	});
}
