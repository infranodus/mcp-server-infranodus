/**
 * Why a request failed, as the API reports it for some failures (YouTube
 * transcripts so far): a stable code and whether trying again can help.
 */
export type ErrorCause = {
	errorCode?: string;
	retryable?: boolean;
	retryAfterSeconds?: number;
};

export function errorCauseOf(response: unknown): ErrorCause {
	if (!response || typeof response !== "object") return {};
	const reply = response as Record<string, unknown>;
	if (typeof reply.errorCode !== "string") return {};
	const cause: ErrorCause = { errorCode: reply.errorCode };
	if (typeof reply.retryable === "boolean") cause.retryable = reply.retryable;
	if (
		typeof reply.retryAfterSeconds === "number" &&
		Number.isFinite(reply.retryAfterSeconds)
	) {
		cause.retryAfterSeconds = reply.retryAfterSeconds;
	}
	return cause;
}

/** The message with its cause spelled out, for errors that travel as text only. */
export function messageWithCause(message: string, cause: ErrorCause): string {
	if (!cause.errorCode) return message;
	if (cause.retryable === undefined) return `${message} (${cause.errorCode})`;
	const advice = cause.retryable
		? cause.retryAfterSeconds
			? `temporary, try again in ${cause.retryAfterSeconds} seconds`
			: "temporary, try again"
		: "trying again will not help";
	return `${message} (${cause.errorCode}: ${advice})`;
}
