import { fetchUrlContentAsText } from "./urlContent.js";
import {
	prepareStatementsPayload,
	prepareWikilinksPayload,
	statementsContextSettings,
	type WikilinksMode,
	type WikilinksPayload,
} from "./wikilinksMode.js";
import { StatementFilter } from "./statementFilter.js";

export interface GraphInputParams {
	text?: string;
	url?: string;
	statements?: string[];
	categories?: string[][];
	timestamps?: string[];
	wikilinksMode?: WikilinksMode;
	/** Turn category labels into [[label]] nodes (default: metadata only). */
	categoriesAsNodes?: boolean;
}

export type GraphInputResult =
	| {
			ok: true;
			payload: WikilinksPayload & { text: string };
			splitStatements?: SplitStatementsNotice;
	  }
	| { ok: false; error: string };

// The API stores one statement per line and per 1000 characters
// (maxStatementLength in the backend), cutting at the last space. A longer
// entry of `statements` is saved as several statements that each carry the
// entry's categories and timestamp, and nothing in the API response says so.
export const MAX_STATEMENT_LENGTH = 1000;

export interface SplitStatementsNotice {
	limit: number;
	statements: { index: number; length: number; reason: string }[];
	note: string;
}

export function findSplitStatements(
	statements: string[],
): SplitStatementsNotice | undefined {
	const split = statements.flatMap((statement, index) => {
		const hasLineBreak = /[\r\n]/.test(statement.trim());
		const tooLong = statement.length > MAX_STATEMENT_LENGTH;
		if (!hasLineBreak && !tooLong) return [];
		const reason =
			hasLineBreak && tooLong
				? "line break and length"
				: hasLineBreak
					? "line break"
					: "length";
		return [{ index, length: statement.length, reason }];
	});
	if (split.length === 0) return undefined;
	return {
		limit: MAX_STATEMENT_LENGTH,
		statements: split,
		note: `${split.length} of ${statements.length} statements were stored as several statements each: a statement is cut at every line break and at ${MAX_STATEMENT_LENGTH} characters. Each part keeps the categories and timestamp of its statement. To keep one statement per entry, shorten these (index is the position in \`statements\`, from 0), then delete the parts with delete_statements and upload them again.`,
	};
}

// ISO 8601 only, deliberately. The API's convertAnyDate() reorders D/M/Y and
// M/D/Y only when one component exceeds 12, so "03.05.2026" meant as 3 May is
// stored as 5 March — silent, plausible, wrong. And what it cannot read at all
// it returns false for, which becomes 1970-01-01 downstream. Neither failure is
// visible to the caller, so anything ambiguous is refused here instead.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function timestampIsParsable(value: string): boolean {
	const trimmed = value.trim();
	return ISO_DATE.test(trimmed) && Number.isFinite(Date.parse(trimmed));
}

/**
 * Validate a caller-supplied statements array and its parallel metadata.
 * Returns null when valid, otherwise the error message to hand back.
 */
export function validateStatementsInput(
	statements: string[],
	categories?: string[][],
	timestamps?: string[],
): string | null {
	if (statements.length === 0) return "statements must not be an empty array";
	if (statements.some((statement) => !statement?.trim()))
		return "statements must not contain empty entries — drop them (and their categories / timestamps entry) before sending";
	// Empty metadata arrays mean "none provided" — only enforce the per-statement
	// pairing when there is actual metadata to pair
	if (categories && categories.length > 0 && categories.length !== statements.length)
		return `categories must have exactly one entry per statement (got ${categories.length} categories for ${statements.length} statements); use an empty array for statements without metadata`;
	if (timestamps && timestamps.length > 0) {
		if (timestamps.length !== statements.length)
			return `timestamps must have exactly one entry per statement (got ${timestamps.length} timestamps for ${statements.length} statements); use an empty string for statements without a date`;
		const bad = timestamps.find(
			(timestamp) => timestamp?.trim() && !timestampIsParsable(timestamp),
		);
		if (bad)
			return `timestamp "${bad}" is not ISO 8601 — use 2026-08-02 or 2026-08-02T14:30:00Z. Day-first and month-first formats are refused because the API cannot tell them apart below the 13th of the month.`;
	}
	return null;
}

/**
 * Resolve the mutually exclusive content inputs (text / url / statements) into
 * the body fields of a graph request. `statements` skips the text-splitting
 * path entirely and carries optional parallel `categories` (metadata labels)
 * and `timestamps` (dates) arrays, one entry per statement.
 */
export async function resolveGraphInput(
	params: GraphInputParams,
): Promise<GraphInputResult> {
	const { statements, categories, timestamps, wikilinksMode } = params;
	const categoriesAsNodes = params.categoriesAsNodes === true;
	const hasText = Boolean(params.text?.trim());
	const hasUrl = Boolean(params.url);

	if (statements && statements.length > 0) {
		if (hasText || hasUrl) {
			return {
				ok: false,
				error:
					"Provide only one of: statements, text, or url — not statements together with text/url",
			};
		}
		const invalid = validateStatementsInput(statements, categories, timestamps);
		if (invalid) return { ok: false, error: invalid };
		return {
			ok: true,
			payload: prepareStatementsPayload(
				statements,
				categories,
				wikilinksMode,
				timestamps,
				categoriesAsNodes,
			) as WikilinksPayload & { text: string },
			splitStatements: findSplitStatements(statements),
		};
	}

	let contentText: string;
	if (hasUrl) {
		const result = await fetchUrlContentAsText(params.url as string);
		if (!result.ok) return { ok: false, error: result.error };
		contentText = result.contentText;
		if (!contentText?.trim())
			return { ok: false, error: "URL did not return any text content" };
	} else if (hasText) {
		contentText = params.text as string;
	} else {
		return {
			ok: false,
			error: "Provide one of: text, url, or statements for analysis",
		};
	}

	return {
		ok: true,
		payload: {
			text: contentText,
			...prepareWikilinksPayload(contentText, wikilinksMode),
		},
	};
}

/** One source: exactly one of text, statements, url or graphName is set
 * (checked by contextItemSchema in schemas/index.ts). */
export interface ContextItem {
	text?: string;
	url?: string;
	graphName?: string;
	statementFilter?: StatementFilter;
	statements?: string[];
	categories?: string[][];
	timestamps?: string[];
}

type ResolvedItem =
	| { text: string }
	| { statements: string[]; categories?: string[][]; timestamps?: string[] };

/** A URL source left out of the comparison because it could not be read. */
export type SkippedContext = { index: number; url: string; reason: string };

export type ResolvedContexts =
	| {
			ok: true;
			contexts: Array<Record<string, unknown>>;
			contextSettings?: Record<string, unknown>;
			skipped: SkippedContext[];
	  }
	| { ok: false; error: string };

export type ResolveContextsOptions = {
	categoriesAsNodes?: boolean;
	/** Fewer readable sources than this fails the call. */
	minimumContexts?: number;
	/** The first source is the one being checked, so it may not be skipped. */
	firstIsRequired?: boolean;
};

// The app answers every unreadable page with one message written for a whole
// list of URLs ("remove some of the URLs"); for a single source it only means
// the page could not be fetched.
const APP_UNREADABLE_PAGES = /not all of your urls were\s+accessible/i;

function readableUrlError(error: string): string {
	return APP_UNREADABLE_PAGES.test(error)
		? "the page could not be fetched or had no readable text"
		: error;
}

function listSkipped(skipped: SkippedContext[]): string {
	return skipped
		.map(({ index, url, reason }) => `index ${index} (${url}): ${reason}`)
		.join("; ");
}

/**
 * Resolve the `contexts` array of the multi-graph comparison tools into the
 * items of a /graphsAndStatements body.
 *
 * Statements are only read when EVERY context has them (routes/graphs.js:
 * `contexts.every(context => context.statements)`), so a statements item in a
 * mixed array is joined into text — what url and graphName items resolve to
 * anyway, and its categories and timestamps are dropped with it.
 *
 * Naming is the app's job: getContextForEntry (lib/context.js) gives every
 * unnamed statements context a uuid fragment, because upstream creates the
 * context by name. Sending statements to an app that predates that fix hangs
 * for two minutes and returns 504, as does sending timestamps to one that
 * predates the missing-`Instruments`-require fix in routes/graphs.js.
 *
 * A URL that cannot be read is left out and reported in `skipped`, so one
 * unreachable page does not throw away the others. The call still fails when
 * fewer than `minimumContexts` sources are left, or when the first source is
 * required and unreadable.
 */
export async function resolveContexts(
	items: ContextItem[],
	fetchGraphTextByName: (
		graphName: string,
		statementFilter?: StatementFilter,
	) => Promise<{ ok: true; text: string } | { ok: false; error: string }>,
	options: ResolveContextsOptions = {},
): Promise<ResolvedContexts> {
	const resolved: ResolvedItem[] = [];
	const skipped: SkippedContext[] = [];

	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.statements !== undefined) {
			const invalid = validateStatementsInput(
				item.statements,
				item.categories,
				item.timestamps,
			);
			if (invalid)
				return { ok: false, error: `Context at index ${i}: ${invalid}` };
			resolved.push({
				statements: item.statements,
				...(item.categories?.length ? { categories: item.categories } : {}),
				...(item.timestamps?.length ? { timestamps: item.timestamps } : {}),
			});
			continue;
		}
		if (item.text !== undefined) {
			if (!item.text.trim())
				return { ok: false, error: `Context at index ${i} has empty text.` };
			resolved.push({ text: item.text });
			continue;
		}
		if (item.url !== undefined) {
			const result = await fetchUrlContentAsText(item.url);
			const reason = !result.ok
				? readableUrlError(result.error)
				: !result.contentText?.trim()
					? "no text content"
					: null;
			if (reason === null) {
				resolved.push({ text: (result as { contentText: string }).contentText });
				continue;
			}
			if (i === 0 && options.firstIsRequired)
				return {
					ok: false,
					error: `The first source, the one being checked, could not be read (${item.url}): ${reason}`,
				};
			skipped.push({ index: i, url: item.url, reason });
			continue;
		}
		if (item.graphName !== undefined) {
			const result = await fetchGraphTextByName(
				item.graphName,
				item.statementFilter,
			);
			if (!result.ok)
				return {
					ok: false,
					error: `Graph at context index ${i} failed: ${result.error}`,
				};
			resolved.push({ text: result.text });
			continue;
		}
		return {
			ok: false,
			error: `Context at index ${i} must be { text }, { statements }, { url }, or { graphName }.`,
		};
	}

	const minimumContexts = options.minimumContexts ?? 1;
	if (resolved.length < minimumContexts) {
		return {
			ok: false,
			error: `Only ${resolved.length} of ${items.length} sources could be read; at least ${minimumContexts} are needed. Unreadable: ${listSkipped(skipped)}`,
		};
	}

	if (!resolved.every((item) => "statements" in item)) {
		return {
			ok: true,
			contexts: resolved.map((item) =>
				"statements" in item ? { text: item.statements.join("\n") } : item,
			),
			skipped,
		};
	}

	const hasCategories = resolved.some(
		(item) =>
			"categories" in item &&
			(item.categories ?? []).some((entry) => entry.length > 0),
	);
	const contextSettings = statementsContextSettings(
		undefined,
		hasCategories,
		options.categoriesAsNodes === true,
	);
	return {
		ok: true,
		contexts: resolved as Array<Record<string, unknown>>,
		...(Object.keys(contextSettings).length > 0 ? { contextSettings } : {}),
		skipped,
	};
}

/**
 * Puts the sources that were left out at the top of a tool's result, where a
 * model reading it will not miss that the answer covers only part of what it
 * asked for.
 */
export function withSkippedContexts<T extends object>(
	output: T,
	skipped: SkippedContext[],
): T | ({ skippedContexts: { note: string; sources: SkippedContext[] } } & T) {
	if (skipped.length === 0) return output;
	return {
		skippedContexts: {
			note: `${skipped.length} URL source(s) could not be read and were left out; the result is built from the other sources.`,
			sources: skipped,
		},
		...output,
	};
}
