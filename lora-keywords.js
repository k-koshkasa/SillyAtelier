/**
 * lora-keywords.js — reusable trigger-keyword resolution for LoRA entries.
 *
 * One precedence chain, shared by the library UI, the SillyAtelierListLoras tool,
 * the writer loraRule and the identity path:
 *   1. user override (entry.keywords)
 *   2. Civitai trainedWords (entry.civitai?.trainedWords)
 *   3. filename heuristics (conservative — a flagged gap beats a wrong guess)
 *   4. gap — surfaced in the UI so the user can supply a keyword
 *
 * No SillyTavern imports: pure logic, unit-tested directly.
 */

/**
 * Conservative trigger extraction from a LoRA file name.
 * Patterns (from the local library):
 *   RLY-thot_shot-KREA2-nell-v1-trigger-rlynell  -> ["rlynell"]
 *   k_doggyhairpull / k_beachlingerie            -> ["k_doggyhairpull", ...]
 * Anything else -> [] (no guessing from arbitrary words).
 * @param {string} fileName
 * @returns {string[]}
 */
export function extractTriggerFromFilename(fileName) {
    const base = String(fileName || '').replace(/\.[a-z0-9]+$/i, ''); // strip extension
    // Version suffixes (_v1, -v2, _V3.1) are not part of the trigger word.
    const stripVersion = (token) => token.replace(/[-_][vV]\d+(?:\.\d+)*$/, '');
    // 1. explicit trigger segment: "...-trigger-XYZ..." or "..._trigger_XYZ..."
    const m = base.match(/[-_]trigger[-_]([A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*)/i);
    if (m) return [stripVersion(m[1])];
    // 2. k_-prefixed tokens (the krea/M naming convention)
    const kTokens = [...base.matchAll(/(?:^|[^A-Za-z0-9])(k_[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*)/gi)]
        .map(x => stripVersion(x[1]))
        .filter(Boolean);
    if (kTokens.length) return kTokens;
    return [];
}

/**
 * Resolve the trigger keywords of a LoRA entry.
 * @param {{keywords?: string[], civitai?: {trainedWords?: string[]}, path?: string, fileName?: string}} entry
 * @returns {{keywords: string[], source: 'user'|'civitai'|'filename'|'none', coverage: 'full'|'partial'|'gap'}}
 */
export function resolveKeywords(entry) {
    const user = (entry?.keywords || []).map(k => String(k).trim()).filter(Boolean);
    if (user.length) return { keywords: user, source: 'user', coverage: 'full' };

    const civitai = (entry?.civitai?.trainedWords || []).map(k => String(k).trim()).filter(Boolean);
    if (civitai.length) return { keywords: civitai, source: 'civitai', coverage: 'full' };

    const fileName = entry?.fileName || String(entry?.path || '').split(/[\\/]/).pop() || '';
    const heur = extractTriggerFromFilename(fileName);
    if (heur.length) return { keywords: heur, source: 'filename', coverage: 'partial' };

    return { keywords: [], source: 'none', coverage: 'gap' };
}