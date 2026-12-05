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
// kept, with their categories and timestamps, and an AI model only marks the
// [[entities]] in them. The counterpart of 'extractEntitiesOnly', where an
// algorithm picks the entities and misses the names that exist only in the
// caller's content. The app does the marking (its 'entity markup' query
// type): the model names the entities of each statement and the app puts the
// brackets around those words, so the text never passes through the model.
// ---------------------------------------------------------------------------

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const withoutBrackets = (text: string) => text.replace(/\[\[([^[\]]+)\]\]/g, "$1");

export interface EntityMarking {
	statements: number;
	marked: number;
	/** Statements stored as the caller sent them, with the reason (index from 0). */
	unchanged: { index: number; reason: string }[];
	/** Forms of an entity (plural, a case) that share the node of its dictionary form. */
	mergedForms: number;
}

interface EntityMarkupResponse {
	statements?: unknown;
	entityMarking?: { unchanged?: { index: number; reason: string }[] };
	/** A form of an entity as written, to the node of its dictionary form. */
	synonyms?: unknown;
	error?: unknown;
	errorCode?: string;
}

/**
 * The app's pairs of an entity form and the node of its dictionary form
 * ("москве" to "[[москва]]"), added to those of the earlier batches. The
 * first replacement of a word is kept.
 */
export function addEntityForms(forms: Record<string, string>, synonyms: unknown): void {
	if (!synonyms || typeof synonyms !== "object" || Array.isArray(synonyms)) return;
	for (const [word, replacement] of Object.entries(synonyms)) {
		if (typeof replacement === "string" && replacement && !(word in forms)) {
			forms[word] = replacement;
		}
	}
}

/** Statements in batches of about chunkSize characters, one request each. */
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
 * The caller's statements with the app's brackets. The app answers one
 * statement for each one sent; a statement is taken from it only when it is
 * the caller's own plus brackets, so the metadata can never drift onto other
 * text.
 */
export function takeMarkedStatements(
	originals: string[],
	response: EntityMarkupResponse,
): { statements: string[]; unchanged: EntityMarking["unchanged"] } {
	const returned = Array.isArray(response.statements) ? response.statements : [];
	const reasons = new Map(
		(response.entityMarking?.unchanged ?? []).map((entry) => [entry.index, entry.reason]),
	);
	const unchanged: EntityMarking["unchanged"] = [];
	const statements = originals.map((original, index) => {
		const marked = returned.length === originals.length ? returned[index] : undefined;
		if (
			typeof marked !== "string" ||
			withoutBrackets(oneLine(marked)) !== withoutBrackets(oneLine(original))
		) {
			unchanged.push({ index, reason: "not returned as sent" });
			return original;
		}
		if (marked === original) {
			unchanged.push({ index, reason: reasons.get(index) ?? "no entity marked" });
		}
		return marked;
	});
	return { statements, unchanged };
}

/**
 * Turn the resolved input of generate/create_knowledge_graph into the same
 * statements with [[entities]] marked by an AI model, built with wikilinksOnly.
 * Statements keep their categories and timestamps. A text is sent as text, so
 * the app splits it the way it stores it, a long paragraph included.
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
	const ownStatements = Boolean(input.statements?.length);
	const originals = ownStatements
		? (input.statements as string[])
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
	const forms: Record<string, string> = {};
	for (const [index, batch] of batches.entries()) {
		await progress.report(
			index,
			`Marking entities: part ${index + 1} of ${batches.length}`,
		);
		const response = (await makeInfraNodusRequest("/aiAdvice", {
			saveToGraphAndRedirect: false,
			aiQueryType: "entity markup",
			mode: "gptchat",
			modelToUse: options.modelToUse ?? DEFAULT_GRAPH_MODEL,
			...(ownStatements
				? { statements: batch }
				: { prompt: [{ role: "user", content: batch.join("\n") }] }),
			...(instructions ? { systemPrompt: instructions } : {}),
		})) as EntityMarkupResponse;
		// A part without any entity is not a failure of the whole text.
		if (response.errorCode === "no_entities") {
			unchanged.push(
				...batch.map((_, i) => ({ index: statements.length + i, reason: "no entity marked" })),
			);
			statements.push(...batch);
			continue;
		}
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
		if (!Array.isArray(response.statements)) {
			return {
				ok: false,
				error:
					"The server did not return marked statements. It may not support aiExtractEntitiesOnly yet; use extractEntitiesOnly instead.",
			};
		}
		addEntityForms(forms, response.synonyms);
		if (ownStatements) {
			const taken = takeMarkedStatements(batch, response);
			unchanged.push(
				...taken.unchanged.map((entry) => ({ ...entry, index: entry.index + statements.length })),
			);
			statements.push(...taken.statements);
		} else {
			// The app split the text itself: its statements are the result.
			const marked = response.statements.filter(
				(statement): statement is string => typeof statement === "string",
			);
			unchanged.push(
				...(response.entityMarking?.unchanged ?? []).map((entry) => ({
					...entry,
					index: entry.index + statements.length,
				})),
			);
			statements.push(...marked);
		}
	}
	await progress.report(batches.length, "Entities marked");

	if (!statements.some((statement) => /\[\[[^[\]]+\]\]/.test(statement))) {
		return {
			ok: false,
			error:
				"The AI model marked no entities in these statements. Try again, choose another model, or use extractEntitiesOnly.",
		};
	}
	const payload = prepareStatementsPayload(
		statements,
		ownStatements ? input.categories : undefined,
		"wikilinksOnly",
		ownStatements ? input.timestamps : undefined,
		options.categoriesAsNodes === true,
	) as WikilinksPayload & { text: string };
	const mergedForms = Object.keys(forms).length;
	return {
		ok: true,
		// The forms become the synonyms of the graph, which the API applies
		// when it builds the nodes. Like every context setting they are stored
		// when the graph is created; the API takes the list as JSON.
		payload:
			mergedForms > 0
				? {
						...payload,
						contextSettings: {
							...payload.contextSettings,
							synonyms: JSON.stringify(forms),
						},
					}
				: payload,
		entityMarking: {
			statements: statements.length,
			marked: statements.length - unchanged.length,
			unchanged,
			mergedForms,
		},
	};
}
