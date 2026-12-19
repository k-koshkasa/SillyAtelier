/**
 * lora-tools.js — the SillyAtelierListLoras tool surface (Tier 2) and the curation
 * round's prompt contract.
 *
 * The writer round runs as a 'quiet' completion and ST's tool pipeline skips
 * that type, so LoRA deep-dives happen in a separate 'normal'-type round that
 * index.js drives itself (see runLoraCurationRound). This file is the pure
 * half: tool-result rendering and the system prompt. Everything here is
 * unit-tested without a browser; registration and the request loop live in
 * index.js.
 *
 * Division of labour (locked 2026-12-15):
 *  - Tier 1 (always visible, in the prompt): buildLorasRule() in prompt.js —
 *    one line per enabled entry: name + the user's own "when" rule.
 *  - Tier 2 (on tool call): this file — full detail for a subset/query.
 *  - Civitai contributes keywords only; prose is never shown to the model
 *    here (it feeds the opt-in WHEN drafting in the library board instead).
 */
import { filterForSubset } from './lora-library.js';
import { LORAS_HEADER } from './prompt.js';

export const LORA_TOOL_NAME = 'SillyAtelierListLoras';
/** Pre-release name; models may still emit it from old prompts/chats. */
export const LEGACY_LORA_TOOL_NAME = 'Krea2ListLoras';

/** The tool result is capped so a whole-library dump cannot drown the round. */
export const TOOL_RESULT_LIMIT = 25;

/**
 * Render the result of one SillyAtelierListLoras call: full per-entry detail
 * (when/what/keywords/tags/strength policy) for the matching subset, capped.
 * @param {Array<Record<string, any>>} library
 * @param {{subset?: string, query?: string}} [args]
 * @returns {string}
 */
export function buildToolResultText(library, args = {}) {
    const matched = filterForSubset(library, args);
    const shown = matched.slice(0, TOOL_RESULT_LIMIT);
    if (!shown.length) {
        return 'No LoRAs in the library match that subset or query. Answer with {"loras":[]}.';
    }
    const lines = shown.map((entry) => {
        const bits = [`- ${String(entry.name).trim()}`];
        if (String(entry.when || '').trim()) {
            bits.push(`when: ${String(entry.when).trim()}`);
        }
        if (String(entry.what || '').trim()) {
            bits.push(`what: ${String(entry.what).trim()}`);
        }
        if (Array.isArray(entry.keywords) && entry.keywords.length) {
            bits.push(`keywords: ${entry.keywords.join(', ')}`);
        }
        if (Array.isArray(entry.categories) && entry.categories.length) {
            bits.push(`tags: ${entry.categories.join(', ')}`);
        }
        if (entry.tunable) {
            const max = Number.isFinite(Number(entry.max)) ? Number(entry.max) : 1;
            bits.push(`tunable ${Number(entry.min) || 0}–${max}: rate effect 1-10`);
        }
        return bits.join(' · ');
    });
    const head = matched.length > shown.length
        ? `${shown.length} of ${matched.length} matches (narrow the subset or query to see the rest):`
        : `${shown.length} match${shown.length === 1 ? '' : 'es'}:`;
    return [head, ...lines].join('\n');
}

/**
 * The quiet-prompt builder for the opt-in WHEN drafting (locked 2026-12-15):
 * ST backend, inputs = persisted lora-manager prose + name/tags/keywords,
 * output prefills a popup for user editing — never auto-saved. The user's own
 * text always wins; this only fills the blank.
 * @param {{name: string, categories?: string[], keywords?: string[], description?: string}} input
 * @returns {string}
 */
export function buildWhenDraftPrompt(input) {
    const categories = Array.isArray(input?.categories) ? input.categories.filter(Boolean) : [];
    const keywords = Array.isArray(input?.keywords) ? input.keywords.filter(Boolean) : [];
    const description = String(input?.description || '').trim();
    return [
        'Write ONE sentence telling an image-prompt writer WHEN to add a LoRA to a picture.',
        'The sentence is a selection rule, not a description: "the moment shows ...", "when the scene is ...".',
        'Mention the visual effect only if it helps the selection decision.',
        '',
        `LoRA name: ${String(input?.name || '').trim() || 'unnamed'}`,
        categories.length ? `Tags: ${categories.join(', ')}` : null,
        keywords.length ? `Trigger keywords: ${keywords.join(', ')}` : null,
        description
            ? `What it does (source prose, may be rough):\n${description.slice(0, 1500)}`
            : 'No description available — infer from the name and keywords; keep the sentence generic but honest.',
        '',
        'Answer with the sentence only. No quotes, no preamble.',
    ].filter((line) => line !== null).join('\n');
}

/**
 * The curation round's system prompt: the same Tier-1 census the writer sees,
 * plus the tool offer and the segment contract for the final answer. The
 * round selects LoRAs only — it never writes the picture prompt itself.
 * @param {string} census buildLorasRule() output (Tier-1 lines + rules)
 * @returns {string}
 */
export function buildCurationSystemPrompt(census) {
    return [
        'You are selecting LoRAs for an image that another model will then describe. You are NOT writing the picture prompt — only the LoRA selection.',
        '',
        census,
        '',
        '### Your job',
        '1. Read the moment described in the user message.',
        '2. Decide which LoRAs above belong in it, matching against each rule — never against the LoRA name.',
        `3. If a line is not enough to decide, call the ${LORA_TOOL_NAME} tool with a subset (category word like "nsfw", "pose", "style") or a query (free text). At most two calls.`,
        '4. Answer with ONLY the segment below — no prose, no picture prompt.',
        '',
        'Final answer format:',
        LORAS_HEADER,
        '{"loras":[{"name":"Exact-Name","effect":6}]}',
        '"effect" only on lines marked [tunable], 1 (subtle) to 10 (extreme). No LoRA belongs in the moment -> {"loras":[]}.',
    ].join('\n');
}