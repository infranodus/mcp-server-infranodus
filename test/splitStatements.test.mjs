import { test } from "node:test";
import assert from "node:assert/strict";
import {
	findSplitStatements,
	resolveGraphInput,
	MAX_STATEMENT_LENGTH,
} from "../dist/utils/graphInput.js";

const atLimit = "a".repeat(MAX_STATEMENT_LENGTH);

test("statements the API keeps whole are not reported", () => {
	assert.equal(findSplitStatements(["[[a]] founded [[b]]", atLimit]), undefined);
	assert.equal(findSplitStatements(["trailing line break\n"]), undefined);
});

test("a statement over the limit is reported with its position and length", () => {
	const notice = findSplitStatements(["short", `${atLimit}b`, "short"]);
	assert.equal(notice.limit, MAX_STATEMENT_LENGTH);
	assert.deepEqual(notice.statements, [
		{ index: 1, length: MAX_STATEMENT_LENGTH + 1, reason: "length" },
	]);
	assert.match(notice.note, /^1 of 3 statements/);
});

test("a line break inside a statement is reported", () => {
	const notice = findSplitStatements(["first line\nsecond line"]);
	assert.equal(notice.statements[0].reason, "line break");
});

test("resolveGraphInput carries the notice for a statements upload only", async () => {
	const long = await resolveGraphInput({ statements: [`${atLimit} b`] });
	assert.equal(long.ok, true);
	assert.equal(long.splitStatements.statements.length, 1);
	const short = await resolveGraphInput({ statements: ["[[a]] founded [[b]]"] });
	assert.equal(short.splitStatements, undefined);
	const text = await resolveGraphInput({ text: `${atLimit} b` });
	assert.equal(text.splitStatements, undefined);
});
