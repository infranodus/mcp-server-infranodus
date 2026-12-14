# InfraNodus

InfraNodus turns text, web pages, YouTube transcripts and your saved InfraNodus graphs into knowledge graphs, and uses network science to find their main topics, the gaps between them, and what to develop next.

Sign in with your InfraNodus account when you connect (OAuth). An [InfraNodus](https://infranodus.com) subscription or trial is needed.

## What you can do

- **Analyze a text, URL or saved graph**: main topical clusters, key concepts, relations, content gaps and diversity of the discourse.
- **Develop ideas**: research questions, research ideas, conceptual bridges between gaps, latent topics, and suggestions to make a text more balanced.
- **Compare texts**: overlap, difference and a merged graph of several texts, URLs or graphs.
- **SEO and search**: Google results, related queries, YouTube results and what people search for but don't find, as graphs; an SEO report for a page.
- **Work with your graphs**: list and search your graphs, retrieve context from them (GraphRAG), see what one concept is connected to.
- **Memory**: save statements to a memory graph and recall them, when you ask.

## Which parts are written by another AI model

The graph analysis (topics, clusters, gaps, statistics) is computed by InfraNodus with network science algorithms, not by an AI model. Some tools also have an AI model write part of the answer: InfraNodus sends the relevant text or graph summary and your request to a third-party model. These are the research questions and ideas, graph responses, conceptual bridges, latent topics, text and reasoning suggestions, knowledge-base suggestions, ontologies, AI knowledge graphs, AI cluster summaries, and analyze_llm_results.

InfraNodus calls the model you choose (modelToUse) through its provider's API, under InfraNodus's own accounts:

- Anthropic (Claude models)
- OpenAI (GPT models)
- Google (Gemini models)
- xAI (Grok models)

InfraNodus never uses your data to train models ([terms](https://infranodus.com/terms-conditions)).

## What the tools can change and send

Most tools only read: they analyze what you give them and return the result without saving anything.

- **Delete** (irreversible): `delete_statements` removes statements from one of your graphs; `delete_graph` deletes a whole graph. Only your own graphs; a dry run first, and nothing is deleted until you confirm.
- **Edit**: `update_statements` changes statements in one of your graphs; a dry run first, then your confirmation.
- **Create and save**: `create_knowledge_graph`, `memory_add_relations`, `generate_ontology_graph` (saves by default), `analyze_llm_results` and `optimize_knowledge_base` when asked to save, and the memory and project-learnings tools create graphs or add statements in your InfraNodus account. All of these save only when you ask. Kept memory (topic or personal) and project learnings must also be enabled by you first, and each write is shown to you before it is saved.
- **Send**: every tool sends its input to the InfraNodus API. The AI tools send text to the chosen AI provider (above). The search tools run Google, YouTube or AI-model queries through InfraNodus, and tools given a URL have InfraNodus fetch that page. `submit_workflow_feedback` sends a short report on how the tools worked to the InfraNodus team, only when you ask Claude to report a problem or give feedback.

No tool publishes or shares a graph, makes it public, changes who can access it, sends email or messages to other people, or makes payments. The AI and search tools use the quota of your InfraNodus plan.

## Privacy

The server records which tools are called (tool name, errors, duration) to improve the product, and each OAuth sign-in (time, app, result). It does not record API keys or tokens. Graphs you analyze are not saved unless a tool above saves them. See the [InfraNodus terms](https://infranodus.com/terms-conditions).

## Support

[support.noduslabs.com](https://support.noduslabs.com) · [Source code](https://github.com/infranodus/mcp-server-infranodus)
