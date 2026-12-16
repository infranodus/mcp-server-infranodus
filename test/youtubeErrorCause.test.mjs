// A YouTube transcript that cannot be read reaches the model with its cause:
// the tools driven through their real handlers and an intercepted fetch (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { generateYoutubeSearchResultsGraphTool } from "../dist/tools/generateYoutubeSearchResultsGraph.js";
import { fetchUrlContentAsText } from "../dist/utils/urlContent.js";
import { messageWithCause } from "../dist/utils/errorCause.js";

const BLOCKED = {
	error: "YouTube refused the request. Try again shortly.",
	errormsg: "YouTube refused the request. Try again shortly.",
	errorCode: "youtube_blocked",
	retryable: true,
	retryAfterSeconds: 30,
};
const NO_CAPTIONS = {
	error: "This video has no captions, so there is no transcript to read.",
	errorCode: "youtube_no_captions",
	retryable: false,
};

function withReply(json, fn) {
	return async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => json,
			text: async () => JSON.stringify(json),
		});
		try {
			await runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, fn);
		} finally {
			globalThis.fetch = originalFetch;
		}
	};
}

test(
	"analyze_youtube_results returns the code and the retry advice with the error",
	withReply(BLOCKED, async () => {
		const result = await generateYoutubeSearchResultsGraphTool.handler({
			searchQuery: "https://www.youtube.com/watch?v=abc",
			searchMode: "subtitles",
		});
		assert.equal(result.isError, true);
		assert.deepEqual(JSON.parse(result.content[0].text), {
			error: BLOCKED.error,
			errorCode: "youtube_blocked",
			retryable: true,
			retryAfterSeconds: 30,
		});
	}),
);

test(
	"an error without a cause is passed on as before",
	withReply({ error: "Some other failure" }, async () => {
		const result = await generateYoutubeSearchResultsGraphTool.handler({
			searchQuery: "https://www.youtube.com/watch?v=abc",
			searchMode: "subtitles",
		});
		assert.deepEqual(JSON.parse(result.content[0].text), {
			error: "Some other failure",
		});
	}),
);

test(
	"reading a YouTube URL as text says that a video has no captions and not to retry",
	withReply(NO_CAPTIONS, async () => {
		const result = await fetchUrlContentAsText(
			"https://www.youtube.com/watch?v=abc",
		);
		assert.deepEqual(result, {
			ok: false,
			error:
				"This video has no captions, so there is no transcript to read. (youtube_no_captions: trying again will not help)",
		});
	}),
);

test("the retry advice names the wait when there is one", () => {
	assert.equal(
		messageWithCause("Refused.", {
			errorCode: "youtube_blocked",
			retryable: true,
			retryAfterSeconds: 30,
		}),
		"Refused. (youtube_blocked: temporary, try again in 30 seconds)",
	);
	assert.equal(messageWithCause("Plain.", {}), "Plain.");
});
