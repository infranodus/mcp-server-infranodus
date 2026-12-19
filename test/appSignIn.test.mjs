// Sign-in through the brand app: the request this server signs and the grant
// the app sends back. The grant is built here the way the app builds it
// (infranodus-app routes/mcpOauth.js), so this test doubles as the contract.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test, describe } from "node:test";
import jwt from "jsonwebtoken";

const SECRET = "shared-test-secret-0123456789abcdef";
process.env.MCP_APP_SHARED_SECRET = SECRET;
const appSignIn = await import("../dist/auth/app-sign-in.js");

const API_KEY = "42:0123456789abcdef";
const REQUEST = {
	client_id: "11111111-1111-4111-8111-111111111111",
	redirect_uri: "https://claude.ai/api/mcp/auth_callback",
	state: "client-state",
	code_challenge: "challenge",
	code_challenge_method: "S256",
	app: "Claude (claude.ai)",
	source: "Claude",
};

function encryptLikeTheApp(apiKey, secret = SECRET) {
	const key = Buffer.from(crypto.hkdfSync("sha256", secret, "", "mcp-app-api-key", 32));
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

function grantLikeTheApp(claims, { secret = SECRET, audience = "app-sign-in-grant" } = {}) {
	return jwt.sign(claims, secret, { algorithm: "HS256", audience, expiresIn: 120 });
}

describe("sign-in through the brand app", () => {
	test("is on when the shared secret is set", () => {
		assert.equal(appSignIn.appSignInEnabled(), true);
	});

	test("a signed request reads back unchanged", () => {
		const token = appSignIn.signAuthorizeRequest(REQUEST);
		assert.deepEqual(appSignIn.verifyAuthorizeRequest(token), REQUEST);
	});

	test("a request signed with another secret is refused", () => {
		const forged = jwt.sign(REQUEST, "other", {
			algorithm: "HS256",
			audience: "app-sign-in-request",
		});
		assert.equal(appSignIn.verifyAuthorizeRequest(forged), null);
	});

	test("an allowed grant yields the request and the key", () => {
		const request = appSignIn.signAuthorizeRequest(REQUEST);
		const grant = grantLikeTheApp({ request, api_key_enc: encryptLikeTheApp(API_KEY) });
		const result = appSignIn.verifyAppGrant(grant);
		assert.equal(result.apiKey, API_KEY);
		assert.deepEqual(result.request, REQUEST);
	});

	test("a denied grant carries no key", () => {
		const request = appSignIn.signAuthorizeRequest(REQUEST);
		const result = appSignIn.verifyAppGrant(grantLikeTheApp({ request, denied: true }));
		assert.equal(result.denied, true);
		assert.equal(result.apiKey, undefined);
	});

	test("a grant must wrap a request this server signed", () => {
		const forgedRequest = jwt.sign(
			{ ...REQUEST, redirect_uri: "https://attacker.example/cb" },
			"other",
			{ algorithm: "HS256", audience: "app-sign-in-request" },
		);
		const grant = grantLikeTheApp({
			request: forgedRequest,
			api_key_enc: encryptLikeTheApp(API_KEY),
		});
		assert.equal(appSignIn.verifyAppGrant(grant), null);
	});

	test("a request cannot be passed off as a grant", () => {
		const request = appSignIn.signAuthorizeRequest(REQUEST);
		assert.equal(appSignIn.verifyAppGrant(request), null);
	});

	test("grants with a wrong audience, secret or key encryption are refused", () => {
		const request = appSignIn.signAuthorizeRequest(REQUEST);
		const claims = { request, api_key_enc: encryptLikeTheApp(API_KEY) };
		assert.equal(
			appSignIn.verifyAppGrant(grantLikeTheApp(claims, { audience: "app-sign-in-request" })),
			null,
		);
		assert.equal(appSignIn.verifyAppGrant(grantLikeTheApp(claims, { secret: "other" })), null);
		assert.equal(
			appSignIn.verifyAppGrant(
				grantLikeTheApp({ request, api_key_enc: encryptLikeTheApp(API_KEY, "other") }),
			),
			null,
		);
		assert.equal(appSignIn.verifyAppGrant(undefined), null);
	});
});
