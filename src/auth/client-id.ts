/**
 * Client ids. Registrations are kept in memory only, so a client that reuses
 * its id after a restart, or reaches another instance, is unknown here. An id
 * is therefore accepted by its format alone, and what an app on the user's
 * computer calls itself travels inside the id: "<uuid>.<base64url name>".
 *
 * Every such app returns to localhost, so the redirect allowlist cannot tell
 * Claude Code from Cursor; the name can. Anyone can register any name, so it
 * only ever labels an app the allowlist could not name.
 */
import crypto from "crypto";
import { trustedRedirectApp, LOCAL_APP } from "./redirect-allowlist.js";

const CLIENT_NAME_MAX_LENGTH = 40;
const CLIENT_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.([A-Za-z0-9_-]{1,240}))?$/i;

export function isClientId(clientId: unknown): clientId is string {
	return typeof clientId === "string" && CLIENT_ID_PATTERN.test(clientId);
}

/** The name a client gives itself, reduced to short plain text. */
export function declaredClientName(name: unknown): string | undefined {
	if (typeof name !== "string") return undefined;
	const plain = name
		.replace(/[^\p{L}\p{N} ._-]/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, CLIENT_NAME_MAX_LENGTH)
		.trim();
	return plain || undefined;
}

/** Other apps keep a plain UUID: the allowlist names them. */
export function issueClientId(redirectUris: string[], clientName: unknown): string {
	const uuid = crypto.randomUUID();
	const name = declaredClientName(clientName);
	const returnsToThisComputer = redirectUris.every((uri) => trustedRedirectApp(uri) === LOCAL_APP);
	if (!name || !returnsToThisComputer) return uuid;
	return `${uuid}.${Buffer.from(name, "utf8").toString("base64url")}`;
}

export function clientNameFromId(clientId: string): string | undefined {
	const encodedName = CLIENT_ID_PATTERN.exec(clientId)?.[1];
	if (!encodedName) return undefined;
	return declaredClientName(Buffer.from(encodedName, "base64url").toString("utf8"));
}
