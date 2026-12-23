/**
 * Sign-in through the brand app (infranodus.com / keywordgraph.com) instead of
 * pasting an API key.
 *
 * The authorize step hands the browser to the app with a signed request. The
 * user logs in there, clicks Allow, and the app creates an API key for this
 * connector and sends it back to /oauth/app/callback, encrypted, inside a
 * short-lived grant. From there the existing authorization-code flow runs
 * unchanged. The app's login cookie never reaches this server.
 *
 * Both halves share MCP_APP_SHARED_SECRET with the app (routes/mcpOauth.js in
 * infranodus-app). Without it, sign-in falls back to the API-key form.
 *
 * Protocol (HS256 JWTs, both signed with the shared secret):
 *   request: aud "app-sign-in-request", 10 min, made here, read by the app
 *            { client_id, redirect_uri, state, scope, code_challenge,
 *              code_challenge_method, app, source }
 *   grant:   aud "app-sign-in-grant", 2 min, made by the app, read here
 *            { request: <the request JWT>, api_key_enc } or
 *            { request: <the request JWT>, denied: true }
 *   api_key_enc: AES-256-GCM, key = HKDF-SHA256(secret, info "mcp-app-api-key"),
 *            base64url(iv 12 | tag 16 | ciphertext)
 */
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { brand } from "../config/brand.js";

// Anyone can get a signed request from /oauth/authorize, so a short secret could be
// guessed offline from one; treat it as unset (the same rule as the app).
const MIN_SHARED_SECRET_LENGTH = 32;
const configuredSecret = process.env.MCP_APP_SHARED_SECRET;
const SHARED_SECRET =
	configuredSecret && configuredSecret.length >= MIN_SHARED_SECRET_LENGTH ? configuredSecret : undefined;
if (configuredSecret && !SHARED_SECRET) {
	console.error(
		`[OAUTH] MCP_APP_SHARED_SECRET is shorter than ${MIN_SHARED_SECRET_LENGTH} characters; sign-in through the app is off`,
	);
}
const REQUEST_AUDIENCE = "app-sign-in-request";
const GRANT_AUDIENCE = "app-sign-in-grant";
const REQUEST_EXPIRY_SECONDS = 600;

export interface AuthorizeRequest {
	client_id: string;
	redirect_uri: string;
	state?: string;
	scope?: string;
	code_challenge: string;
	code_challenge_method: "S256";
	/** Shown on the consent page, e.g. "Claude (claude.ai)". */
	app: string;
	/** Stored on the API key so the user can see which app it belongs to. */
	source: string;
	/** What an app on the user's computer calls itself, e.g. "Claude Code". Unverified. */
	client_name?: string;
}

export type AppGrant =
	| { request: AuthorizeRequest; apiKey: string }
	| { request: AuthorizeRequest; denied: true };

export function appSignInEnabled(): boolean {
	return Boolean(SHARED_SECRET);
}

export function appAuthorizeUrl(): string {
	return process.env.APP_AUTHORIZE_URL || `https://${brand.domain}/oauth/mcp/authorize`;
}

export function signAuthorizeRequest(request: AuthorizeRequest): string {
	return jwt.sign(request, requireSecret(), {
		algorithm: "HS256",
		audience: REQUEST_AUDIENCE,
		expiresIn: REQUEST_EXPIRY_SECONDS,
	});
}

export function verifyAuthorizeRequest(token: unknown): AuthorizeRequest | null {
	if (typeof token !== "string" || !SHARED_SECRET) return null;
	try {
		const { iat, exp, aud, ...request } = jwt.verify(token, SHARED_SECRET, {
			algorithms: ["HS256"],
			audience: REQUEST_AUDIENCE,
		}) as AuthorizeRequest & jwt.JwtPayload;
		return request;
	} catch {
		return null;
	}
}

/** Reads the grant the app sends back. The request inside must be one this server signed. */
export function verifyAppGrant(token: unknown): AppGrant | null {
	if (typeof token !== "string" || !SHARED_SECRET) return null;
	let grant: { request?: unknown; api_key_enc?: unknown; denied?: unknown };
	try {
		grant = jwt.verify(token, SHARED_SECRET, {
			algorithms: ["HS256"],
			audience: GRANT_AUDIENCE,
		}) as typeof grant;
	} catch {
		return null;
	}
	const request = verifyAuthorizeRequest(grant.request);
	if (!request) return null;
	if (grant.denied === true) return { request, denied: true };
	const apiKey = decryptGrantApiKey(grant.api_key_enc);
	return apiKey ? { request, apiKey } : null;
}

function grantEncryptionKey(): Buffer {
	return Buffer.from(crypto.hkdfSync("sha256", requireSecret(), "", "mcp-app-api-key", 32));
}

function decryptGrantApiKey(encrypted: unknown): string | null {
	if (typeof encrypted !== "string") return null;
	try {
		const raw = Buffer.from(encrypted, "base64url");
		const decipher = crypto.createDecipheriv(
			"aes-256-gcm",
			grantEncryptionKey(),
			raw.subarray(0, 12),
		);
		decipher.setAuthTag(raw.subarray(12, 28));
		return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString(
			"utf8",
		);
	} catch {
		return null;
	}
}

function requireSecret(): string {
	if (!SHARED_SECRET) throw new Error("MCP_APP_SHARED_SECRET is not set");
	return SHARED_SECRET;
}
