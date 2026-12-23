// Client ids: what an app on the user's computer calls itself travels inside
// the id, so it survives a restart of this server (src/auth/client-id.ts).
import assert from "node:assert/strict";
import { test, describe } from "node:test";

const clientId = await import("../dist/auth/client-id.js");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOCAL = ["http://localhost:33418/callback"];

describe("client ids", () => {
	test("an app on this computer carries its name in its id", () => {
		const id = clientId.issueClientId(LOCAL, "Claude Code");
		assert.equal(clientId.isClientId(id), true);
		assert.equal(clientId.clientNameFromId(id), "Claude Code");
	});

	test("an app the allowlist names, or one with no name, gets a plain UUID", () => {
		assert.match(clientId.issueClientId(["https://claude.ai/api/mcp/auth_callback"], "Claude"), UUID);
		assert.match(clientId.issueClientId([...LOCAL, "https://claude.ai/api/mcp/auth_callback"], "Claude"), UUID);
		assert.match(clientId.issueClientId(LOCAL, undefined), UUID);
	});

	test("a plain UUID is still a client id, with no name", () => {
		const id = "11111111-1111-4111-8111-111111111111";
		assert.equal(clientId.isClientId(id), true);
		assert.equal(clientId.clientNameFromId(id), undefined);
	});

	test("a name is reduced to short plain text, on the way in and on the way out", () => {
		assert.equal(clientId.declaredClientName(' <b>Evil</b>\n"app" '), "b Evil b app");
		assert.equal(clientId.declaredClientName("x".repeat(100)).length, 40);
		assert.equal(clientId.declaredClientName("<>"), undefined);
		const forged = `11111111-1111-4111-8111-111111111111.${Buffer.from("<script>x</script>").toString("base64url")}`;
		assert.equal(clientId.clientNameFromId(forged), "script x script");
	});

	test("anything else is refused", () => {
		assert.equal(clientId.isClientId("not-a-client"), false);
		assert.equal(clientId.isClientId("11111111-1111-4111-8111-111111111111.a b"), false);
		assert.equal(clientId.isClientId(undefined), false);
	});
});
