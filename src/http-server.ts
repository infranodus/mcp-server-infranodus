/**
 * HTTP Server entry point for the MCP Server
 * Exposes the MCP server over HTTP with OAuth2-style authentication
 */

import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import crypto from "crypto";
import * as dotenv from "dotenv";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import createServer from "./index.js";
import type { ServerVariant } from "./directory.js";
import {
	exchangeApiKeyForToken,
	verifyAccessToken,
	revokeSession,
	getSessionCount,
	registerClient,
	createAuthorizationCode,
	exchangeAuthorizationCode,
	validateApiKey,
} from "./auth/oauth-provider.js";
import {
	trustedRedirectApp,
	redirectDisplayHost,
	LOCAL_APP,
} from "./auth/redirect-allowlist.js";
import {
	appAuthorizeUrl,
	appSignInEnabled,
	signAuthorizeRequest,
	verifyAppGrant,
	verifyAuthorizeRequest,
} from "./auth/app-sign-in.js";
import { brandLogoHtml } from "./auth/brandLogo.js";
import { recordSignIn } from "./auth/signInLog.js";
import * as http from "http";
import { Socket } from "net";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
	TokenRequest,
	ErrorResponse,
	AuthenticatedRequest,
	ClientRegistrationRequest,
} from "./auth/types.js";
import { brand, brandApiBase } from "./config/brand.js";
import { serverInfo } from "./config/index.js";

// Load environment variables
dotenv.config();

// Configuration
const PORT = parseInt(process.env.PORT || "3000", 10);
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
const BRAND_API_BASE = brandApiBase();
// MCP endpoint for the ChatGPT / Codex plugin directory (createServer variant "openai").
const OPENAI_PATH = "/openai";
// MCP endpoint for the Claude connector directory (createServer variant "claude").
const CLAUDE_PATH = "/claude";
// Directory endpoints, each with its own path-specific OAuth metadata.
const DIRECTORY_ENDPOINTS = [
	{ path: OPENAI_PATH, variant: "openai" },
	{ path: CLAUDE_PATH, variant: "claude" },
] as const;

function redirectToClient(
	res: Response,
	redirectUri: string,
	params: Record<string, string>,
	state: unknown,
): void {
	const redirectUrl = new URL(redirectUri);
	for (const [name, value] of Object.entries(params)) {
		redirectUrl.searchParams.set(name, value);
	}
	if (typeof state === "string" && state) redirectUrl.searchParams.set("state", state);
	res.redirect(redirectUrl.toString());
}

// OAuth 2.1 and the MCP spec require PKCE with S256; every supported client sends it.
function hasS256Challenge(codeChallenge: unknown, codeChallengeMethod: unknown): boolean {
	return (
		typeof codeChallenge === "string" &&
		codeChallenge.length > 0 &&
		codeChallengeMethod === "S256"
	);
}

const PKCE_REQUIRED_MESSAGE = "PKCE with code_challenge_method S256 is required";

function escapeHtml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const UNTRUSTED_REDIRECT_MESSAGE =
	`redirect_uri is not a recognised app address. Sign-in is only sent back to known apps or to localhost. ` +
	`Connect with your ${brand.name} API key as a Bearer token instead, or contact ${brand.domain} support to have the app added.`;

// Store auth info on request (using a symbol to avoid conflicts with MCP SDK)
const AUTH_KEY = Symbol("auth");

interface AuthenticatedExpressRequest extends Request {
	[AUTH_KEY]?: AuthenticatedRequest;
}

// Create Express app
const app = express();

// Trust proxy for correct protocol detection behind reverse proxies (Fly.io, etc.)
app.set("trust proxy", true);

// Middleware
app.use(
	helmet({
		contentSecurityPolicy: false, // Disable for SSE compatibility
	}),
);
app.use(
	cors({
		origin: CORS_ORIGIN,
		credentials: true,
	}),
);
app.use(express.json());

// Log ALL incoming requests
app.use((req: Request, res: Response, next: NextFunction) => {
	console.log(`[HTTP] ${req.method} ${req.path} from ${req.ip}`);
	console.log(
		`[HTTP] Headers: ${JSON.stringify({
			authorization: req.headers.authorization ? "[present]" : "[missing]",
			"content-type": req.headers["content-type"],
			accept: req.headers.accept,
		})}`,
	);
	next();
});

// Store transports per session for MCP (Streamable HTTP)
const transports = new Map<string, StreamableHTTPServerTransport>();

// Store SSE transports per session for legacy MCP clients
// userId is stored alongside the transport to prevent session hijacking
const sseTransports = new Map<
	string,
	{ transport: SSEServerTransport; userId: number }
>();

/**
 * Auth middleware - validates Bearer token and attaches auth info to request.
 * Supports both JWT access tokens (from OAuth flow) and raw API keys.
 */
/**
 * Protected-resource metadata URL for the requested endpoint (RFC 9728):
 * each directory endpoint (/openai, /claude) has its own path-specific
 * document.
 */
function resourceMetadataUrl(req: Request): string {
	const baseUrl = `${req.protocol}://${req.get("host")}`;
	const suffix =
		DIRECTORY_ENDPOINTS.find(({ path }) => req.path.startsWith(path))?.path ??
		"";
	return `${baseUrl}/.well-known/oauth-protected-resource${suffix}`;
}

async function authMiddleware(
	req: Request,
	res: Response,
	next: NextFunction,
): Promise<void> {
	console.log(`[AUTH] Checking auth for ${req.method} ${req.path}`);
	const authHeader = req.headers.authorization;

	if (!authHeader || !authHeader.startsWith("Bearer ")) {
		console.log(`[AUTH] Missing or invalid Authorization header`);
		res.setHeader(
			"WWW-Authenticate",
			`Bearer resource_metadata="${resourceMetadataUrl(req)}"`,
		);
		const error: ErrorResponse = {
			error: "unauthorized",
			error_description: "Missing or invalid Authorization header",
		};
		res.status(401).json(error);
		return;
	}

	const token = authHeader.slice(7); // Remove "Bearer " prefix
	console.log(`[AUTH] Token present, verifying...`);

	// Try JWT verification first (fast path for OAuth-authenticated clients)
	const authInfo = verifyAccessToken(token);
	if (authInfo) {
		console.log(
			`[AUTH] Authenticated via JWT as ${authInfo.userName} (${authInfo.userId})`,
		);
		(req as AuthenticatedExpressRequest)[AUTH_KEY] = authInfo;
		next();
		return;
	}

	// JWT failed — try treating the token as a raw API key
	console.log(`[AUTH] JWT verification failed, trying as raw API key...`);
	try {
		const userInfo = await validateApiKey(token);
		if (userInfo) {
			console.log(
				`[AUTH] Authenticated via raw API key as ${userInfo.userName} (${userInfo.userId})`,
			);
			(req as AuthenticatedExpressRequest)[AUTH_KEY] = {
				userId: userInfo.userId,
				userName: userInfo.userName,
				apiKey: token,
				sessionId: crypto.randomUUID(),
			};
			next();
			return;
		}
	} catch (err) {
		console.log(`[AUTH] Raw API key validation error: ${err}`);
	}

	console.log(`[AUTH] All authentication methods failed`);
	res.setHeader(
		"WWW-Authenticate",
		`Bearer resource_metadata="${resourceMetadataUrl(req)}"`,
	);
	const error: ErrorResponse = {
		error: "invalid_token",
		error_description: "Access token is invalid or expired",
	};
	res.status(401).json(error);
}

/**
 * Helper to get auth info from request
 */
function getAuth(req: Request): AuthenticatedRequest | undefined {
	return (req as AuthenticatedExpressRequest)[AUTH_KEY];
}

// ============================================================================
// OAuth2 Endpoints
// ============================================================================

/**
 * POST /oauth/register - Dynamic Client Registration (RFC 7591)
 */
app.post("/oauth/register", (req: Request, res: Response) => {
	try {
		const body = req.body as ClientRegistrationRequest;

		if (
			!body.redirect_uris ||
			!Array.isArray(body.redirect_uris) ||
			body.redirect_uris.length === 0
		) {
			res.status(400).json({
				error: "invalid_request",
				error_description:
					"redirect_uris is required and must be a non-empty array",
			});
			return;
		}

		const clientResponse = registerClient(body);
		res.status(201).json(clientResponse);
	} catch (error) {
		console.error("Client registration error:", error);
		res.status(500).json({
			error: "server_error",
			error_description: "Internal server error",
		});
	}
});

/**
 * GET /oauth/authorize - Authorization endpoint (shows form)
 */
app.get("/oauth/authorize", (req: Request, res: Response) => {
	const {
		response_type,
		client_id,
		redirect_uri,
		scope,
		state,
		code_challenge,
		code_challenge_method,
	} = req.query;

	// Validate required parameters
	if (response_type !== "code") {
		res.status(400).json({ error: "unsupported_response_type" });
		return;
	}

	if (!client_id || typeof client_id !== "string") {
		res.status(400).json({
			error: "invalid_request",
			error_description: "client_id is required",
		});
		return;
	}

	// Accept any UUID-formatted client_id (stateless - no need for pre-registration)
	// This is necessary because client registrations don't persist across instances/restarts
	const uuidRegex =
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
	if (!uuidRegex.test(client_id)) {
		res.status(400).json({
			error: "invalid_client",
			error_description: "Invalid client_id format",
		});
		return;
	}

	if (!redirect_uri || typeof redirect_uri !== "string") {
		res.status(400).json({
			error: "invalid_request",
			error_description: "redirect_uri is required",
		});
		return;
	}

	// Only send the user back to a known app or to their own computer
	// (auth/redirect-allowlist.ts). Anything else could be an attacker's site.
	const redirectApp = trustedRedirectApp(redirect_uri);
	if (!redirectApp) {
		recordSignIn({
			outcome: "refused_redirect",
			redirectUri: redirect_uri,
			clientId: client_id,
		});
		res.status(400).json({
			error: "invalid_request",
			error_description: UNTRUSTED_REDIRECT_MESSAGE,
		});
		return;
	}

	if (!hasS256Challenge(code_challenge, code_challenge_method)) {
		redirectToClient(
			res,
			redirect_uri,
			{ error: "invalid_request", error_description: PKCE_REQUIRED_MESSAGE },
			state,
		);
		return;
	}

	// The app is named by where the sign-in returns to, which the allowlist
	// vouches for. A registered client_name is free text anyone can set.
	const destinationLabel =
		redirectApp === LOCAL_APP
			? LOCAL_APP
			: `${redirectApp} (${redirectDisplayHost(redirect_uri)})`;

	if (appSignInEnabled() && req.query.method !== "api_key") {
		recordSignIn({
			outcome: "app_sign_in_started",
			redirectUri: redirect_uri,
			clientId: client_id,
			app: redirectApp,
		});
		const request = signAuthorizeRequest({
			client_id,
			redirect_uri,
			state: typeof state === "string" ? state : undefined,
			scope: typeof scope === "string" ? scope : undefined,
			code_challenge: code_challenge as string,
			code_challenge_method: "S256",
			app: destinationLabel,
			source: redirectApp === LOCAL_APP ? "Local app" : redirectApp,
		});
		res.redirect(`${appAuthorizeUrl()}?request=${encodeURIComponent(request)}`);
		return;
	}

	recordSignIn({
		outcome: "form_shown",
		redirectUri: redirect_uri,
		clientId: client_id,
		app: redirectApp,
	});
	const destination = escapeHtml(destinationLabel);
	const safeClientId = escapeHtml(client_id);
	const safeRedirectUri = escapeHtml(redirect_uri);
	const safeState = escapeHtml(String(state || ""));
	const safeScope = escapeHtml(String(scope || ""));
	const safeCodeChallenge = escapeHtml(String(code_challenge || ""));
	const safeCodeChallengeMethod = escapeHtml(
		String(code_challenge_method || ""),
	);

	// Render a simple HTML authorization form
	const html = `
<!DOCTYPE html>
<html>
<head>
	<title>${brand.name} MCP - Authorize</title>
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<style>
		body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 50px auto; padding: 20px; }
		.logo { display: block; width: 100%; height: auto; margin-bottom: 28px; }
		h1 { color: #333; font-size: 24px; }
		.client-name { color: #666; margin-bottom: 20px; }
		label { display: block; margin: 15px 0 5px; font-weight: 500; }
		input { width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 4px; box-sizing: border-box; }
		button { width: 100%; padding: 12px; background: #4F46E5; color: white; border: none; border-radius: 4px; font-size: 16px; cursor: pointer; margin-top: 20px; }
		button:hover { background: #4338CA; }
		.info { background: #F3F4F6; padding: 15px; border-radius: 4px; margin-bottom: 20px; font-size: 14px; color: #666; }
		.info a { color: #4F46E5; }
		.redirect { border: 1px solid #F59E0B; background: #FFFBEB; padding: 15px; border-radius: 4px; margin-bottom: 20px; font-size: 14px; color: #555; }
		.redirect code { display: block; margin: 8px 0; font-size: 13px; color: #111; word-break: break-all; }
	</style>
</head>
<body>
	${brandLogoHtml(brand.id)}
	<h1>Authorize Access to ${brand.name}</h1>
	<p class="client-name">You are connecting: <strong>${destination}</strong></p>
	<div class="info">
		Enter your ${brand.name} API key to authorize this application to access your ${brand.name} data.
		You can get your API key at <a href="https://${brand.domain}/api-access" target="_blank" rel="noopener noreferrer">${brand.domain}/api-access</a>.
	</div>
	<div class="redirect">
		After you authorize, you will be sent back to:
		<code>${safeRedirectUri}</code>
		Only continue if you recognise this address. If you do not, close this page and do not enter your API key.
	</div>
	<form method="POST" action="/oauth/authorize">
		<input type="hidden" name="client_id" value="${safeClientId}">
		<input type="hidden" name="redirect_uri" value="${safeRedirectUri}">
		<input type="hidden" name="response_type" value="code">
		<input type="hidden" name="state" value="${safeState}">
		<input type="hidden" name="scope" value="${safeScope}">
		<input type="hidden" name="code_challenge" value="${safeCodeChallenge}">
		<input type="hidden" name="code_challenge_method" value="${safeCodeChallengeMethod}">
		<label for="api_key">${brand.name} API Key</label>
		<input type="password" id="api_key" name="api_key" required placeholder="Enter your API key">
		<button type="submit">Authorize</button>
	</form>
</body>
</html>`;

	res.type("html").send(html);
});

/**
 * POST /oauth/authorize - Process authorization (form submission)
 */
app.post(
	"/oauth/authorize",
	express.urlencoded({ extended: true }),
	async (req: Request, res: Response) => {
		const {
			client_id,
			redirect_uri,
			response_type,
			state,
			scope,
			code_challenge,
			code_challenge_method,
			api_key,
		} = req.body;

		// Validate client_id format (stateless - accept any valid UUID)
		const uuidRegex =
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
		if (!client_id || !uuidRegex.test(client_id)) {
			res.status(400).json({ error: "invalid_client" });
			return;
		}

		// Same check as the form: the POST can be sent without ever loading it
		const redirectApp = trustedRedirectApp(redirect_uri);
		if (!redirectApp) {
			recordSignIn({
				outcome: "refused_redirect",
				redirectUri: redirect_uri,
				clientId: client_id,
			});
			res.status(400).json({
				error: "invalid_request",
				error_description: UNTRUSTED_REDIRECT_MESSAGE,
			});
			return;
		}

		if (!hasS256Challenge(code_challenge, code_challenge_method)) {
			redirectToClient(
				res,
				redirect_uri,
				{ error: "invalid_request", error_description: PKCE_REQUIRED_MESSAGE },
				state,
			);
			return;
		}

		// Validate API key
		if (!api_key) {
			const redirectUrl = new URL(redirect_uri);
			redirectUrl.searchParams.set("error", "access_denied");
			redirectUrl.searchParams.set("error_description", "API key is required");
			if (state) redirectUrl.searchParams.set("state", state);
			res.redirect(redirectUrl.toString());
			return;
		}

		const userInfo = await validateApiKey(api_key);
		recordSignIn({
			outcome: userInfo ? "success" : "invalid_key",
			redirectUri: redirect_uri,
			clientId: client_id,
			app: redirectApp,
			userId: userInfo?.userId,
		});
		if (!userInfo) {
			const redirectUrl = new URL(redirect_uri);
			redirectUrl.searchParams.set("error", "access_denied");
			redirectUrl.searchParams.set("error_description", "Invalid API key");
			if (state) redirectUrl.searchParams.set("state", state);
			res.redirect(redirectUrl.toString());
			return;
		}

		// Create authorization code
		const code = createAuthorizationCode(
			client_id,
			redirect_uri,
			api_key,
			scope,
			code_challenge,
			code_challenge_method,
		);

		// Redirect with code
		const redirectUrl = new URL(redirect_uri);
		redirectUrl.searchParams.set("code", code);
		if (state) redirectUrl.searchParams.set("state", state);
		res.redirect(redirectUrl.toString());
	},
);

/**
 * GET /oauth/app/callback - The brand app returns here after the user allowed
 * or refused the connection (auth/app-sign-in.ts).
 */
app.get("/oauth/app/callback", async (req: Request, res: Response) => {
	const grant = verifyAppGrant(req.query.grant);
	if (!grant) {
		res.status(400).json({
			error: "invalid_request",
			error_description:
				"This sign-in link is invalid or has expired. Start connecting again from your AI app.",
		});
		return;
	}
	const { request } = grant;
	const redirectApp = trustedRedirectApp(request.redirect_uri);
	if (!redirectApp) {
		res.status(400).json({
			error: "invalid_request",
			error_description: UNTRUSTED_REDIRECT_MESSAGE,
		});
		return;
	}

	if ("denied" in grant) {
		recordSignIn({
			outcome: "denied",
			redirectUri: request.redirect_uri,
			clientId: request.client_id,
			app: redirectApp,
		});
		redirectToClient(
			res,
			request.redirect_uri,
			{ error: "access_denied", error_description: "The connection was not allowed" },
			request.state,
		);
		return;
	}

	const userInfo = await validateApiKey(grant.apiKey);
	recordSignIn({
		outcome: userInfo ? "success" : "invalid_key",
		redirectUri: request.redirect_uri,
		clientId: request.client_id,
		app: redirectApp,
		userId: userInfo?.userId,
	});
	if (!userInfo) {
		redirectToClient(
			res,
			request.redirect_uri,
			{ error: "server_error", error_description: "The new API key could not be verified" },
			request.state,
		);
		return;
	}

	const code = createAuthorizationCode(
		request.client_id,
		request.redirect_uri,
		grant.apiKey,
		request.scope,
		request.code_challenge,
		request.code_challenge_method,
	);
	redirectToClient(res, request.redirect_uri, { code }, request.state);
});

/**
 * GET /oauth/app/api-key - "Use an API key instead" on the app's consent page:
 * back to the API-key form for the same sign-in.
 */
app.get("/oauth/app/api-key", (req: Request, res: Response) => {
	const request = verifyAuthorizeRequest(req.query.request);
	if (!request) {
		res.status(400).json({
			error: "invalid_request",
			error_description:
				"This sign-in link is invalid or has expired. Start connecting again from your AI app.",
		});
		return;
	}
	const params = new URLSearchParams({
		response_type: "code",
		client_id: request.client_id,
		redirect_uri: request.redirect_uri,
		code_challenge: request.code_challenge,
		code_challenge_method: request.code_challenge_method,
		method: "api_key",
	});
	if (request.state) params.set("state", request.state);
	if (request.scope) params.set("scope", request.scope);
	res.redirect(`/oauth/authorize?${params}`);
});

/**
 * POST /oauth/token - Exchange authorization code or API key for access token
 */
app.post(
	"/oauth/token",
	express.urlencoded({ extended: true }),
	async (req: Request, res: Response) => {
		try {
			let {
				grant_type,
				code,
				redirect_uri,
				client_id,
				client_secret,
				code_verifier,
				api_key,
			} = req.body;

			// Support client_secret_basic authentication (credentials in Authorization header)
			const authHeader = req.headers.authorization;
			if (authHeader && authHeader.startsWith("Basic ")) {
				const base64Credentials = authHeader.slice(6);
				const credentials = Buffer.from(base64Credentials, "base64").toString(
					"utf-8",
				);
				const [headerClientId, headerClientSecret] = credentials.split(":");
				if (headerClientId) client_id = headerClientId;
				if (headerClientSecret) client_secret = headerClientSecret;
			}

			// Handle authorization_code grant
			if (grant_type === "authorization_code") {
				if (!code || !redirect_uri || !client_id) {
					res.status(400).json({
						error: "invalid_request",
						error_description:
							"Missing required parameters for authorization_code grant",
					});
					return;
				}

				// Note: We skip strict client validation here because:
				// 1. Multiple server instances don't share client registration state
				// 2. The real authentication is via the API key in the auth code
				// 3. The authorization code itself validates the client_id and redirect_uri

				const tokenResponse = await exchangeAuthorizationCode(
					code,
					client_id,
					redirect_uri,
					code_verifier,
				);
				if (!tokenResponse) {
					res.status(400).json({
						error: "invalid_grant",
						error_description: "Invalid or expired authorization code",
					});
					return;
				}

				res.json(tokenResponse);
				return;
			}

			// Handle direct API key exchange (for backward compatibility)
			if (api_key || (!grant_type && req.body.api_key)) {
				const key = api_key || req.body.api_key;
				const tokenResponse = await exchangeApiKeyForToken(key);

				if (!tokenResponse) {
					res.status(401).json({
						error: "invalid_grant",
						error_description: `Invalid ${brand.name} API key`,
					});
					return;
				}

				res.json(tokenResponse);
				return;
			}

			res.status(400).json({
				error: "unsupported_grant_type",
				error_description: "Supported grant types: authorization_code, api_key",
			});
		} catch (error) {
			console.error("Token exchange error:", error);
			res.status(500).json({
				error: "server_error",
				error_description: "Internal server error",
			});
		}
	},
);

/**
 * POST /oauth/revoke - Revoke an access token
 */
app.post("/oauth/revoke", authMiddleware, (req: Request, res: Response) => {
	const auth = getAuth(req);
	if (auth) {
		revokeSession(auth.sessionId);
	}
	res.status(200).json({ revoked: true });
});

/**
 * GET /.well-known/oauth-authorization-server - OAuth2 Authorization Server Metadata (RFC 8414)
 */
app.get(
	"/.well-known/oauth-authorization-server",
	(req: Request, res: Response) => {
		const baseUrl = `${req.protocol}://${req.get("host")}`;
		res.json({
			issuer: baseUrl,
			authorization_endpoint: `${baseUrl}/oauth/authorize`,
			token_endpoint: `${baseUrl}/oauth/token`,
			registration_endpoint: `${baseUrl}/oauth/register`,
			revocation_endpoint: `${baseUrl}/oauth/revoke`,
			token_endpoint_auth_methods_supported: [
				"client_secret_basic",
				"client_secret_post",
				"none",
			],
			grant_types_supported: ["authorization_code", "refresh_token"],
			response_types_supported: ["code"],
			code_challenge_methods_supported: ["S256", "plain"],
			scopes_supported: ["mcp", "read", "write"],
			service_documentation: `${baseUrl}/`,
		});
	},
);

/**
 * GET /.well-known/openid-configuration - OpenID Connect Discovery (some clients check this)
 */
app.get("/.well-known/openid-configuration", (req: Request, res: Response) => {
	const baseUrl = `${req.protocol}://${req.get("host")}`;
	res.json({
		issuer: baseUrl,
		authorization_endpoint: `${baseUrl}/oauth/authorize`,
		token_endpoint: `${baseUrl}/oauth/token`,
		registration_endpoint: `${baseUrl}/oauth/register`,
		revocation_endpoint: `${baseUrl}/oauth/revoke`,
		token_endpoint_auth_methods_supported: [
			"client_secret_basic",
			"client_secret_post",
			"none",
		],
		grant_types_supported: ["authorization_code", "refresh_token"],
		response_types_supported: ["code"],
		code_challenge_methods_supported: ["S256", "plain"],
		scopes_supported: ["mcp", "read", "write"],
	});
});

/**
 * GET /.well-known/oauth-protected-resource - OAuth2 Protected Resource Metadata (RFC 9728)
 * MCP clients fetch this to discover the authorization server for this resource.
 */
app.get(
	"/.well-known/oauth-protected-resource",
	(req: Request, res: Response) => {
		const baseUrl = `${req.protocol}://${req.get("host")}`;
		res.json({
			resource: baseUrl,
			authorization_servers: [baseUrl],
			scopes_supported: ["mcp", "read", "write"],
			bearer_methods_supported: ["header"],
		});
	},
);

/**
 * GET /.well-known/oauth-protected-resource/openai and /claude - path-specific
 * metadata for the directory endpoints (RFC 9728 §3.1). Same authorization
 * server; only the resource identifier differs.
 */
for (const { path } of DIRECTORY_ENDPOINTS) {
	app.get(
		`/.well-known/oauth-protected-resource${path}`,
		(req: Request, res: Response) => {
			const baseUrl = `${req.protocol}://${req.get("host")}`;
			res.json({
				resource: `${baseUrl}${path}`,
				authorization_servers: [baseUrl],
				scopes_supported: ["mcp", "read", "write"],
				bearer_methods_supported: ["header"],
			});
		},
	);
}

// ============================================================================
// MCP Endpoints
// ============================================================================

/**
 * Send a synthetic MCP request through a transport (used for auto-initialization).
 * Creates mock HTTP objects, passes the body, and discards the response.
 */
async function sendSyntheticRequest(
	transport: StreamableHTTPServerTransport,
	body: any,
	headers: Record<string, string> = {},
): Promise<void> {
	const method = body?.method || "unknown";
	console.log(`[MCP:auto-init] Sending synthetic "${method}" request`);

	const socket = new Socket();
	socket.on("error", (err) => {
		console.log(`[MCP:auto-init] Socket error (ignored): ${err.message}`);
	});
	const mockReq = new http.IncomingMessage(socket);
	mockReq.method = "POST";
	mockReq.headers = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		...headers,
	};
	const mockRes = new http.ServerResponse(mockReq);
	const discardSocket = new Socket();
	discardSocket.on("error", (err) => {
		console.log(
			`[MCP:auto-init] Discard socket error (ignored): ${err.message}`,
		);
	});
	mockRes.assignSocket(discardSocket);

	let responseBody = "";
	const originalEnd = mockRes.end.bind(mockRes);
	mockRes.end = (chunk?: any, ...args: any[]) => {
		if (chunk) {
			responseBody += typeof chunk === "string" ? chunk : chunk.toString();
		}
		console.log(
			`[MCP:auto-init] "${method}" response: status=${mockRes.statusCode} body=${responseBody.slice(0, 300)}`,
		);
		return (originalEnd as any)(chunk, ...args);
	};

	try {
		await transport.handleRequest(mockReq, mockRes, body);
		console.log(`[MCP:auto-init] "${method}" handleRequest completed`);
	} catch (e) {
		console.error(`[MCP:auto-init] "${method}" handleRequest threw:`, e);
	}

	socket.destroy();
	discardSocket.destroy();
}

/**
 * Auto-initialize a newly created transport by sending synthetic initialize
 * and initialized messages. Used when a client resumes a stale session
 * (e.g. after server restart) without re-sending initialize.
 */
async function autoInitializeTransport(
	transport: StreamableHTTPServerTransport,
	sessionId: string,
): Promise<void> {
	await sendSyntheticRequest(transport, {
		jsonrpc: "2.0",
		method: "initialize",
		id: "auto-init",
		params: {
			protocolVersion: "2025-03-26",
			clientInfo: { name: "auto-reinit", version: "1.0.0" },
			capabilities: {},
		},
	});

	await sendSyntheticRequest(
		transport,
		{
			jsonrpc: "2.0",
			method: "notifications/initialized",
		},
		{ "mcp-session-id": sessionId },
	);
}

/**
 * Handle MCP requests with per-user sessions
 */
async function handleMcpRequest(
	req: Request,
	res: Response,
	variant: ServerVariant = "default",
) {
	const auth = getAuth(req);
	if (!auth) {
		console.log("[MCP] Request rejected: no auth");
		res.status(401).json({ error: "unauthorized" });
		return;
	}

	console.log(
		`[MCP] ${req.method} request from user ${auth.userName} (${auth.userId})`,
	);
	console.log(
		`[MCP] Headers:`,
		JSON.stringify({
			"content-type": req.headers["content-type"],
			"mcp-session-id": req.headers["mcp-session-id"],
			accept: req.headers["accept"],
		}),
	);
	// Log what the request is, never its content: tool arguments carry the
	// user's own texts.
	const rpc = Array.isArray(req.body) ? req.body[0] : req.body;
	console.log(
		`[MCP] Request: method=${rpc?.method ?? "-"} tool=${rpc?.params?.name ?? "-"} bytes=${JSON.stringify(req.body ?? "").length}`,
	);

	// Use session ID as the transport key. Each directory endpoint gets its
	// own key so one token used on several endpoints never shares a server
	// instance.
	const sessionId =
		variant === "default" ? auth.sessionId : `${auth.sessionId}-${variant}`;
	let transport = transports.get(sessionId);

	// Check for existing session ID in request (for session reuse)
	const existingSessionId = req.headers["mcp-session-id"] as string | undefined;
	if (existingSessionId) {
		console.log(
			`[MCP] Existing MCP session ID in header: ${existingSessionId}`,
		);
	}

	// Check if this is an initialize request - if so, close old transport and create fresh one
	const isInitializeRequest = req.body?.method === "initialize";
	if (isInitializeRequest && transport) {
		console.log(
			`[MCP] Received initialize on existing session, closing old transport`,
		);
		try {
			await transport.close();
		} catch (e) {
			// Ignore close errors
		}
		transports.delete(sessionId);
		transport = undefined;
	}

	if (!transport) {
		console.log(`[MCP] Creating new transport for session ${sessionId}`);
		transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: () => sessionId,
			onsessioninitialized: (newSessionId) => {
				console.log(`[MCP] Session initialized: ${newSessionId}`);
			},
		});

		const config = {
			apiKey: auth.apiKey,
			apiBase: BRAND_API_BASE,
			userId: auth.userId,
			userName: auth.userName,
		};
		const server = createServer({ config, variant });

		await server.connect(transport);
		console.log(`[MCP] Server connected to transport (${variant})`);

		transports.set(sessionId, transport);

		transport.onclose = () => {
			console.log(`[MCP] Transport closed for session ${sessionId}`);
			transports.delete(sessionId);
		};

		// If the client didn't send initialize (e.g. resuming a stale session after
		// server restart), auto-initialize the transport so the real request succeeds.
		if (!isInitializeRequest) {
			console.log(
				`[MCP] Auto-initializing transport for stale session ${sessionId}`,
			);
			try {
				await autoInitializeTransport(transport, sessionId);
				console.log(
					`[MCP] Auto-initialization completed for session ${sessionId}`,
				);
			} catch (e) {
				console.error(
					`[MCP] Auto-initialization failed for session ${sessionId}:`,
					e,
				);
			}
		}
	} else {
		console.log(`[MCP] Reusing existing transport for session ${sessionId}`);
	}

	try {
		// Log response headers, sizes and status (never the content)
		const originalWrite = res.write.bind(res);
		const originalEnd = res.end.bind(res);
		const originalSetHeader = res.setHeader.bind(res);

		res.setHeader = (name: string, value: any) => {
			console.log(`[MCP] Response header: ${name} = ${value}`);
			return originalSetHeader(name, value);
		};

		res.write = (chunk: any, ...args: any[]) => {
			const data = typeof chunk === "string" ? chunk : chunk?.toString?.();
			console.log(`[MCP] Response write: ${data?.length ?? 0} chars`);
			return (originalWrite as any)(chunk, ...args);
		};

		res.end = (chunk?: any, ...args: any[]) => {
			if (chunk) {
				const data = typeof chunk === "string" ? chunk : chunk?.toString?.();
				console.log(`[MCP] Response end with data: ${data?.length ?? 0} chars`);
			}
			console.log(`[MCP] Response ended, status: ${res.statusCode}`);
			return (originalEnd as any)(chunk, ...args);
		};

		// Handle the request (cast to IncomingMessage for MCP SDK compatibility)
		await transport.handleRequest(
			req as unknown as import("http").IncomingMessage,
			res as unknown as import("http").ServerResponse,
			req.body,
		);
		console.log(`[MCP] handleRequest completed`);
	} catch (error) {
		console.error(`[MCP] Error handling request:`, error);
		throw error;
	}
}

/**
 * POST /mcp - Handle MCP messages
 */
app.post("/mcp", authMiddleware, async (req: Request, res: Response) => {
	try {
		await handleMcpRequest(req, res);
	} catch (error) {
		console.error("MCP POST error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

/**
 * GET /mcp - Auto-detect transport:
 *   SSE client (no mcp-session-id, Accept: text/event-stream) → SSE transport
 *   Streamable HTTP client (has mcp-session-id) → existing Streamable HTTP
 */
app.get("/mcp", authMiddleware, async (req: Request, res: Response) => {
	try {
		const wantsSSE =
			!req.headers["mcp-session-id"] &&
			req.headers.accept?.includes("text/event-stream");

		if (wantsSSE) {
			await handleSseConnection(req, res);
		} else {
			await handleMcpRequest(req, res);
		}
	} catch (error) {
		console.error("MCP GET /mcp error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

/**
 * /openai (ChatGPT / Codex plugin) and /claude (Claude connector directory) -
 * Streamable HTTP endpoints for the directory variants of the server (see
 * src/directory.ts). POST, GET and DELETE behave like /mcp; no legacy SSE.
 */
for (const { path, variant } of DIRECTORY_ENDPOINTS) {
	for (const method of ["post", "get", "delete"] as const) {
		app[method](path, authMiddleware, async (req: Request, res: Response) => {
			try {
				await handleMcpRequest(req, res, variant);
			} catch (error) {
				console.error(`MCP ${method.toUpperCase()} ${path} error:`, error);
				if (!res.headersSent) {
					res.status(500).json({ error: "Internal server error" });
				}
			}
		});
	}
}

/**
 * DELETE /mcp - End MCP session
 */
app.delete("/mcp", authMiddleware, async (req: Request, res: Response) => {
	try {
		await handleMcpRequest(req, res);
	} catch (error) {
		console.error("MCP DELETE error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

// ============================================================================
// Legacy SSE Transport Endpoints (for clients like Make.com)
// ============================================================================

/**
 * Shared helper: establish an SSE connection for the authenticated user.
 * Creates an SSEServerTransport, wires up an MCP server, and starts streaming.
 */
async function handleSseConnection(req: Request, res: Response): Promise<void> {
	const auth = getAuth(req);
	if (!auth) {
		res.status(401).json({ error: "unauthorized" });
		return;
	}

	console.log(
		`[SSE] New SSE connection from ${auth.userName} (${auth.userId})`,
	);

	const transport = new SSEServerTransport("/message", res);
	const sessionId = transport.sessionId;
	sseTransports.set(sessionId, { transport, userId: auth.userId });

	const config = {
		apiKey: auth.apiKey,
		apiBase: BRAND_API_BASE,
		userId: auth.userId,
		userName: auth.userName,
	};
	const server = createServer({ config });

	transport.onclose = () => {
		console.log(`[SSE] Transport closed for session ${sessionId}`);
		sseTransports.delete(sessionId);
	};

	await server.connect(transport);
	console.log(`[SSE] Server connected, session ${sessionId}`);
}

/**
 * GET /sse - Establish SSE stream (legacy MCP transport)
 * The client connects here first to get an SSE stream, then POSTs messages to /message
 */
app.get("/sse", authMiddleware, async (req: Request, res: Response) => {
	try {
		await handleSseConnection(req, res);
	} catch (error) {
		console.error("SSE GET /sse error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

/**
 * POST /message - Receive messages from SSE clients (legacy MCP transport)
 */
app.post("/message", authMiddleware, async (req: Request, res: Response) => {
	const sessionId = req.query.sessionId as string;
	if (!sessionId) {
		res.status(400).json({ error: "Missing sessionId query parameter" });
		return;
	}

	const session = sseTransports.get(sessionId);
	if (!session) {
		res.status(404).json({
			error: "Session not found. The SSE connection may have been closed.",
		});
		return;
	}

	const auth = getAuth(req);
	if (!auth || auth.userId !== session.userId) {
		res.status(403).json({ error: "Session belongs to a different user" });
		return;
	}

	console.log(`[SSE] POST /message for session ${sessionId}`);
	try {
		await session.transport.handlePostMessage(req, res, req.body);
	} catch (error) {
		console.error(`[SSE] Error handling message:`, error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

// ============================================================================
// LLM Documentation Endpoints (llms.txt standard)
// ============================================================================

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function serveLlmsFile(filename: string, res: Response): void {
	const filePath = path.resolve(__dirname, "../", filename);
	try {
		const content = fs.readFileSync(filePath, "utf-8");
		res.type("text/markdown; charset=utf-8").send(content);
	} catch {
		res.status(404).send(`${filename} not found`);
	}
}

app.get("/llms.txt", (_req: Request, res: Response) => {
	serveLlmsFile("llms.txt", res);
});

app.get("/llms-full.txt", (_req: Request, res: Response) => {
	serveLlmsFile("llms-full.txt", res);
});

/**
 * GET /.well-known/openai-apps-challenge - OpenAI plugin directory domain
 * verification. Serves the token from OPENAI_APPS_CHALLENGE as plain text
 * (exactly the token, nothing else); 404 when the variable is unset.
 */
app.get("/.well-known/openai-apps-challenge", (_req: Request, res: Response) => {
	const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
	if (!token) {
		res.status(404).type("text/plain").send("Not found");
		return;
	}
	res.type("text/plain; charset=utf-8").send(token);
});

// ============================================================================
// Health & Status Endpoints
// ============================================================================

/**
 * GET /health - Health check endpoint
 */
app.get("/health", (req: Request, res: Response) => {
	res.json({
		status: "healthy",
		timestamp: new Date().toISOString(),
		sessions: getSessionCount(),
		transports: transports.size,
	});
});

/**
 * GET / - Server info (only when no auth header and not an MCP/SSE client)
 */
app.get("/", (req: Request, res: Response, next: NextFunction) => {
	// If auth header is present, treat as MCP request
	if (req.headers.authorization) {
		return next();
	}
	// If client wants SSE or MCP, let it fall through to authMiddleware (→ 401 triggers OAuth)
	if (req.headers.accept?.includes("text/event-stream")) {
		return next();
	}
	res.json({
		name: `${brand.name} MCP Server`,
		version: serverInfo.version,
		description: `MCP server for ${brand.name} knowledge graph analysis`,
		endpoints: {
			oauth: {
				token: "POST /oauth/token",
				revoke: "POST /oauth/revoke",
				metadata: "GET /.well-known/oauth-authorization-server",
			},
			mcp: {
				messages: "POST / or POST /mcp",
				notifications: "GET / or GET /mcp",
				disconnect: "DELETE / or DELETE /mcp",
			},
			health: "GET /health",
			llms: {
				index: "GET /llms.txt",
				full: "GET /llms-full.txt",
			},
		},
		authentication: "Bearer token (obtain via /oauth/token with api_key)",
	});
});

/**
 * POST / - Handle MCP messages at root (for clients that POST to base URL)
 */
app.post("/", authMiddleware, async (req: Request, res: Response) => {
	try {
		console.log(`[MCP] Handling POST / as MCP request`);
		await handleMcpRequest(req, res);
	} catch (error) {
		console.error("MCP POST / error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

/**
 * GET / with auth - Auto-detect transport:
 *   SSE client (no mcp-session-id, Accept: text/event-stream) → SSE transport
 *   Streamable HTTP client (has mcp-session-id) → existing Streamable HTTP
 */
app.get("/", authMiddleware, async (req: Request, res: Response) => {
	try {
		const wantsSSE =
			!req.headers["mcp-session-id"] &&
			req.headers.accept?.includes("text/event-stream");

		if (wantsSSE) {
			await handleSseConnection(req, res);
		} else {
			await handleMcpRequest(req, res);
		}
	} catch (error) {
		console.error("MCP GET / error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

/**
 * DELETE / - End MCP session at root
 */
app.delete("/", authMiddleware, async (req: Request, res: Response) => {
	try {
		await handleMcpRequest(req, res);
	} catch (error) {
		console.error("MCP DELETE / error:", error);
		if (!res.headersSent) {
			res.status(500).json({ error: "Internal server error" });
		}
	}
});

// ============================================================================
// Start Server
// ============================================================================

// Handle graceful shutdown
process.on("SIGINT", () => {
	console.log("\nShutting down HTTP server...");
	for (const transport of transports.values()) {
		transport.close();
	}
	for (const session of sseTransports.values()) {
		session.transport.close();
	}
	process.exit(0);
});

process.on("SIGTERM", () => {
	console.log("\nShutting down HTTP server...");
	for (const transport of transports.values()) {
		transport.close();
	}
	for (const session of sseTransports.values()) {
		session.transport.close();
	}
	process.exit(0);
});

// Start the server
app.listen(PORT, () => {
	console.log(`${brand.name} MCP HTTP Server running on port ${PORT}`);
	console.log(`  - Health: http://localhost:${PORT}/health`);
	console.log(`  - OAuth token: POST http://localhost:${PORT}/oauth/token`);
	console.log(`  - MCP endpoint: http://localhost:${PORT}/mcp`);
	console.log(`  - SSE endpoint: http://localhost:${PORT}/sse (legacy)`);
	console.log("");
	console.log("Environment:");
	console.log(`  - CORS_ORIGIN: ${CORS_ORIGIN}`);
	console.log(`  - ${brand.envPrefix}_API_BASE: ${BRAND_API_BASE}`);
	console.log(
		`  - JWT_SECRET: ${process.env.JWT_SECRET ? "[set]" : "[generated]"}`,
	);
});
