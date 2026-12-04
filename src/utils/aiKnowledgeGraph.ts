import { makeInfraNodusRequest } from "../api/client.js";
import { ToolHandlerContext } from "../types/index.js";
import { chunkByLines } from "./chunkByLines.js";
import { ProgressReporter } from "./progress.js";
import { extractLineSeparatedStatements } from "./transformers.js";
import { prepareStatementsPayload, type WikilinksPayload } from "./wikilinksMode.js";
import { DEFAULT_GRAPH_MODEL } from "../config/models.js";

const DEFAULT_CHUNK_SIZE = 12000;
const WIKILINK = /\[\[[^[\]]+\]\]/g;

/** The app's 'entity graph' prompt promises at least two [[entities]] per
 * statement; anything else (a stray heading, a code fence) is not a relation. */
export function connectsTwoEntities(statement: string): boolean {
	return (statement.match(WIKILINK)?.length ?? 0) >= 2;
}

export type EntityStatementsResult =
	| { ok: true; statements: string[]; chunks: number }
	| { ok: false; error: string };

/**
 * modifyAnalyzedText 'aiKnowledgeGraph': an AI model writes [[entity]]
 * statements about the input — a topic or a text — with the app's
 * 'entity graph' prompt, one /aiAdvice call per chunk. Nothing is saved here.
 */
export async function generateEntityStatements(
	{
		source,
		modelToUse,
		instructions,
		chunkSize = DEFAULT_CHUNK_SIZE,
	}: {
		source: string;
		modelToUse?: string;
		instructions?: string;
		chunkSize?: number;
	},
	context?: ToolHandlerContext,
): Promise<EntityStatementsResult> {
	const chunks = chunkByLines(source.trim(), chunkSize);
	if (chunks.length === 0) {
		return { ok: false, error: "Provide a topic or a text to build the knowledge graph from." };
	}

	const progress = new ProgressReporter(context ?? {}, chunks.length);
	const statements: string[] = [];
	for (const [index, chunk] of chunks.entries()) {
		await progress.report(
			index,
			`Writing entity statements: part ${index + 1} of ${chunks.length}`,
		);
		const response = await makeInfraNodusRequest("/aiAdvice", {
			saveToGraphAndRedirect: false,
			aiQueryType: "entity graph",
			mode: "gptchat",
			modelToUse: modelToUse ?? DEFAULT_GRAPH_MODEL,
			prompt: [{ role: "user", content: chunk }],
			modifyAnalyzedText: "none",
			replaceEntities: false,
			...(instructions?.trim() ? { systemPrompt: instructions.trim() } : {}),
		});
		// /aiAdvice returns error envelopes with HTTP 200.
		if (response.error) {
			const message =
				typeof response.error === "object"
					? JSON.stringify(response.error)
					: String(response.error);
			return {
				ok: false,
				error:
					chunks.length > 1
						? `Part ${index + 1} of ${chunks.length} failed: ${message}`
						: message,
			};
		}
		statements.push(
			...extractLineSeparatedStatements(response).filter(connectsTwoEntities),
		);
	}
	await progress.report(chunks.length, "Entity statements written");

	if (statements.length === 0) {
		return {
			ok: false,
			error:
				"The AI model returned no statements with two [[entities]]. Try again, give more context, or choose another model.",
		};
	}
	return { ok: true, statements, chunks: chunks.length };
}

/**
 * Turn the resolved input of generate/create_knowledge_graph into the
 * statements payload of an AI knowledge graph: entity statements written by
 * the AI, built with wikilinksOnly so only those [[entities]] become nodes.
 * Categories and timestamps of the input do not carry over to AI statements.
 */
export async function aiKnowledgeGraphPayload(
	input: WikilinksPayload & { text: string },
	options: { modelToUse?: string; instructions?: string },
	context?: ToolHandlerContext,
): Promise<{ ok: true; payload: WikilinksPayload & { text: string } } | { ok: false; error: string }> {
	const source = input.statements?.length ? input.statements.join("\n") : input.text;
	const generated = await generateEntityStatements({ source, ...options }, context);
	if (!generated.ok) return generated;
	return {
		ok: true,
		payload: prepareStatementsPayload(
			generated.statements,
			undefined,
			"wikilinksOnly",
		) as WikilinksPayload & { text: string },
	};
}

// ---------------------------------------------------------------------------
// modifyAnalyzedText 'aiExtractEntitiesOnly': the caller's own statements are
// kept, with their categories and timestamps, and an AI model only puts
// [[brackets]] around the entities in them. The counterpart of
// 'extractEntitiesOnly', where an algorithm picks the entities and misses the
// names that exist only in the caller's content.
// ---------------------------------------------------------------------------

// The API stores at most this many characters per statement and cuts the rest
// into a second one.
const STATEMENT_MAX_LENGTH = 1000;

// Sent as the user's instructions of the app's 'entity graph' prompt, which
// gives them precedence over its own rules on what to write.
export const MARK_ENTITIES_INSTRUCTIONS = [
	"Do not write new statements. The input is a numbered list of statements, one per line, in the form `N| text`.",
	"Return every line exactly once, in the same order, with the same number and exactly the same words and punctuation.",
	"Change nothing except adding [[double square brackets]] around the entities.",
	"Mark every important entity a statement names: products, features, pages, tools, services, files, organizations, people, places and key concepts, including names that are specific to this content.",
	"Put the brackets around the words as they stand in the text, and mark an entity wherever it occurs.",
	"Do not mark generic words. Leave existing [[brackets]] as they are. A line that names no entity is returned unchanged.",
	"Do not merge, split, shorten, translate or reorder lines.",
].join(" ");

const NUMBERED_LINE = /^(\d+)\|\s?(.*)$/;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const withoutBrackets = (text: string) => text.replace(/\[\[([^[\]]+)\]\]/g, "$1");

export function numberStatements(statements: string[], offset = 0): string {
	return statements
		.map((statement, index) => `${offset + index + 1}| ${oneLine(statement)}`)
		.join("\n");
}

export interface EntityMarking {
	statements: number;
	marked: number;
	/** Statements stored as the caller sent them, with the reason (index from 0). */
	unchanged: { index: number; reason: string }[];
}

/**
 * Take the model's lines back onto the caller's statements. A line is used
 * only when it is the caller's statement plus brackets and nothing else, so
 * the model can never reword, drop or invent content; anything else keeps the
 * original text.
 */
export function mergeMarkedStatements(
	originals: string[],
	lines: string[],
): { statements: string[]; unchanged: EntityMarking["unchanged"] } {
	const returned = new Map<number, string>();
	for (const line of lines) {
		const match = NUMBERED_LINE.exec(line.trim());
		if (match && !returned.has(Number(match[1]))) {
			returned.set(Number(match[1]), oneLine(match[2]));
		}
	}
	const unchanged: EntityMarking["unchanged"] = [];
	const statements = originals.map((original, index) => {
		const marked = returned.get(index + 1);
		const keep = (reason: string) => {
			unchanged.push({ index, reason });
			return original;
		};
		if (marked === undefined) return keep("not returned by the model");
		if (withoutBrackets(marked) !== withoutBrackets(oneLine(original)))
			return keep("the model changed the text");
		if (marked === oneLine(original)) return keep("no entity marked");
		if (marked.length > STATEMENT_MAX_LENGTH && original.length <= STATEMENT_MAX_LENGTH)
			return keep(`over ${STATEMENT_MAX_LENGTH} characters with the brackets`);
		return marked;
	});
	return { statements, unchanged };
}

/** Statements in batches the model can return whole (about chunkSize characters). */
function batchStatements(statements: string[], chunkSize: number): string[][] {
	const batches: string[][] = [];
	let size = 0;
	for (const statement of statements) {
		if (batches.length === 0 || size + statement.length > chunkSize) {
			batches.push([]);
			size = 0;
		}
		batches[batches.length - 1].push(statement);
		size += statement.length;
	}
	return batches;
}

/**
 * Turn the resolved input of generate/create_knowledge_graph into the same
 * statements with [[entities]] marked by an AI model, built with wikilinksOnly.
 * A text is taken line by line; categories and timestamps stay on their
 * statements.
 */
export async function aiMarkedEntitiesPayload(
	input: WikilinksPayload & { text: string },
	options: {
		modelToUse?: string;
		instructions?: string;
		categoriesAsNodes?: boolean;
		chunkSize?: number;
	},
	context?: ToolHandlerContext,
): Promise<
	| { ok: true; payload: WikilinksPayload & { text: string }; entityMarking: EntityMarking }
	| { ok: false; error: string }
> {
	const originals = input.statements?.length
		? input.statements
		: input.text
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
	if (originals.length === 0) {
		return { ok: false, error: "Provide the statements or the text to mark the entities in." };
	}

	const instructions = options.instructions?.trim();
	const batches = batchStatements(originals, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
	const progress = new ProgressReporter(context ?? {}, batches.length);
	const statements: string[] = [];
	const unchanged: EntityMarking["unchanged"] = [];
	for (const [index, batch] of batches.entries()) {
		await progress.report(
			index,
			`Marking entities: part ${index + 1} of ${batches.length}`,
		);
		const response = await makeInfraNodusRequest("/aiAdvice", {
			saveToGraphAndRedirect: false,
			aiQueryType: "entity graph",
			mode: "gptchat",
			modelToUse: options.modelToUse ?? DEFAULT_GRAPH_MODEL,
			prompt: [{ role: "user", content: numberStatements(batch) }],
			modifyAnalyzedText: "none",
			replaceEntities: false,
			systemPrompt: instructions
				? `${MARK_ENTITIES_INSTRUCTIONS}\n\nWhich entities to mark: ${instructions}`
				: MARK_ENTITIES_INSTRUCTIONS,
		});
		// /aiAdvice returns error envelopes with HTTP 200.
		if (response.error) {
			const message =
				typeof response.error === "object"
					? JSON.stringify(response.error)
					: String(response.error);
			return {
				ok: false,
				error:
					batches.length > 1
						? `Part ${index + 1} of ${batches.length} failed: ${message}`
						: message,
			};
		}
		const merged = mergeMarkedStatements(batch, extractLineSeparatedStatements(response));
		unchanged.push(
			...merged.unchanged.map((entry) => ({ ...entry, index: entry.index + statements.length })),
		);
		statements.push(...merged.statements);
	}
	await progress.report(batches.length, "Entities marked");

	if (!statements.some((statement) => /\[\[[^[\]]+\]\]/.test(statement))) {
		return {
			ok: false,
			error:
				"The AI model marked no entities in these statements. Try again, choose another model, or use extractEntitiesOnly.",
		};
	}
	return {
		ok: true,
		payload: prepareStatementsPayload(
			statements,
			input.categories,
			"wikilinksOnly",
			input.timestamps,
			options.categoriesAsNodes === true,
		) as WikilinksPayload & { text: string },
		entityMarking: {
			statements: statements.length,
			marked: statements.length - unchanged.length,
			unchanged,
		},
	};
}
