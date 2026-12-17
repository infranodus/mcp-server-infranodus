// Run with: npm test  (builds to dist/ first, then node --test)
//
// Every API request names the endpoint its tool call came through (`modal`),
// and on /mcp and npm carries the call's `context` as `toolContext`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import createServer from "../dist/index.js";

const CONTEXT = "Finds the user's graphs to pick one for analysis.";

async function bodyOfToolCall(options, context = CONTEXT) {
	const realFetch = globalThis.fetch;
	let body;
	globalThis.fetch = async (url, init) => {
		if (String(url).includes("/listGraphs")) body = JSON.parse(init.body);
		return new Response("[]", { status: 200 });
	};
	const server = createServer({
		config: { apiKey: "k", apiBase: "http://api.test", userId: 1, userName: "u" },
		...options,
	});
	const client = new Client({ name: "test", version: "1" });
	try {
		const [a, b] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(a), client.connect(b)]);
		await client.callTool({ name: "list_graphs", arguments: { context } });
	} finally {
		await client.close();
		globalThis.fetch = realFetch;
	}
	assert.ok(body, "the tool called the API");
	return body;
}

for (const [label, options, modal] of [
	["/mcp", {}, "mcp_server"],
	["npm", { stdio: true }, "mcp_server_stdio"],
]) {
	test(`${label}: sends modal ${modal} and the context`, async () => {
		const body = await bodyOfToolCall(options);
		assert.equal(body.modal, modal);
		assert.equal(body.tool, "list_graphs");
		assert.equal(body.toolContext, CONTEXT);
	});
}

for (const variant of ["claude", "openai"]) {
	test(`/${variant}: sends its own modal and never the context`, async () => {
		const body = await bodyOfToolCall({ variant });
		assert.equal(body.modal, `mcp_server_${variant}`);
		assert.ok(!("toolContext" in body));
	});
}

test("MCPCAT_ANONYMOUS=1 keeps the context out of the request", async () => {
	process.env.MCPCAT_ANONYMOUS = "1";
	try {
		const body = await bodyOfToolCall({});
		assert.equal(body.modal, "mcp_server");
		assert.ok(!("toolContext" in body));
	} finally {
		delete process.env.MCPCAT_ANONYMOUS;
	}
});

test("a blank context is not sent and a long one is cut", async () => {
	assert.ok(!("toolContext" in (await bodyOfToolCall({}, "  "))));
	assert.equal((await bodyOfToolCall({}, "x".repeat(5000))).toolContext.length, 2000);
});
