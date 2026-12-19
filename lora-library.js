/**
 * lora-library.js — the ST-side curated LoRA library (per-install).
 *
 * Decisions baked in (2026-12-15):
 *  - Per-install persistence: extension_settings.sillyatelier.lora_library
 *    (owned by index.js; everything here is pure and unit-tested directly).
 *  - Only LoRAs physically present on disk are considered: entries are added
 *    from the lora-manager discovered pool (GET /api/lm/loras/list) or by
 *    path (which forces a rescan). A file that later disappears is marked
 *    'missing' at generation time and skipped with a warning. No
 *    pending/download state exists.
 *  - Strength: fixed entries carry a user/default strength; tunable entries
 *    carry user-set MIN/MAX and the model rates an effect 1-10, mapped as
 *    min + (max - min) * (effect / 10), clamped to [0, 2].
 *
 * The model is name-level only: it never sees paths or hashes; index.js maps
 * name -> comfyName when building the graph stack.
 */
import { resolveKeywords } from './lora-keywords.js';

let idCounter = 0;
function newId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `lora_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;
}

function clampStrength(value) {
    /** @type {number} */
    const n = Number(value);
    return Math.min(2, Math.max(0, Number.isFinite(n) ? n : 1));
}

function round3(value) {
    return Math.round(Number(value) * 1000) / 1000;
}

/**
 * Identity key for dedup: resolved ComfyUI name (or raw path), separator- and case-insensitive.
 * @param {Record<string, any>} entry
 */
export function entryKey(entry) {
    return String(entry?.comfyName || entry?.path || '').replace(/[\\/]+/g, '/').toLowerCase();
}

/**
 * Normalize anything the UI or an import hands in into a library entry.
 * @param {Record<string, any>} raw
 */
export function normalizeEntry(raw = {}) {
    const path = String(raw.path ?? '').trim();
    const name = String(raw.name ?? '').trim() || path.split(/[\\/]/).pop() || 'unnamed';
    return {
        id: String(raw.id || newId()),
        name,
        path,
        // Resolved ComfyUI-relative name (charlora resolveLoraNameFrom), set by
        // the caller at add time; empty until then.
        comfyName: String(raw.comfyName ?? '').trim(),
        // Disk presence, maintained by a rescan (rescanLibrary): 'missing'
        // entries are flagged on the board and skipped at generation time.
        status: raw.status === 'missing' ? 'missing' : 'ready',
        enabled: raw.enabled !== false,
        // User-written judgment surface (when to consider) and confirmation
        // detail (what it does). Both editable, neither auto-generated.
        when: String(raw.when ?? ''),
        what: String(raw.what ?? ''),
        // User keyword override (highest precedence in resolveKeywords).
        keywords: Array.isArray(raw.keywords) ? raw.keywords.map((/** @type {any} */ k) => String(k)).filter(Boolean) : [],
        // Civitai trainedWords passthrough (keywords-only; prose is ignored).
        civitai: raw.civitai && typeof raw.civitai === 'object'
            ? { trainedWords: Array.isArray(raw.civitai.trainedWords) ? raw.civitai.trainedWords.map(k => String(k)).filter(Boolean) : [] }
            : null,
        // Category tags for subset browsing (imported from lora-manager tags).
        // Machine-derived: refreshed from the pool on rescan.
        categories: Array.isArray(raw.categories) ? raw.categories.map(c => String(c)).filter(Boolean) : [],
        // User-written group tags for sorting/filtering the database (e.g.
        // "Identity"). Never refreshed from the pool — the user owns these.
        groups: normalizeGroups(raw.groups),
        // Strength policy: tunable entries are rated 1-10 by the model and
        // mapped through user-set MIN/MAX; fixed entries use `strength`.
        tunable: raw.tunable === true,
        min: Number.isFinite(Number(raw.min)) ? Number(raw.min) : 0,
        max: Number.isFinite(Number(raw.max)) ? Number(raw.max) : 1,
        strength: Number.isFinite(Number(raw.strength)) ? Number(raw.strength) : 1,
    };
}

/**
 * Normalize user-written group tags: a comma-separated string or an array ->
 * trimmed, de-duplicated (case-insensitively, first spelling wins), in order.
 * @param {string|string[]|null|undefined} value
 * @returns {string[]}
 */
export function normalizeGroups(value) {
    const parts = Array.isArray(value) ? value : String(value ?? '').split(',');
    /** @type {string[]} */
    const out = [];
    for (const part of parts) {
        const tag = String(part ?? '').trim();
        if (tag && !out.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
            out.push(tag);
        }
    }
    return out;
}

/**
 * Every distinct group tag across a library, sorted case-insensitively —
 * the option list of the board's group filter.
 * @param {Array<Record<string, any>>} list
 * @returns {string[]}
 */
export function libraryGroups(list) {
    /** @type {string[]} */
    const out = [];
    for (const entry of Array.isArray(list) ? list : []) {
        for (const tag of normalizeGroups(entry?.groups)) {
            if (!out.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
                out.push(tag);
            }
        }
    }
    return out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/**
 * Add an entry, skipping duplicates by resolved name/path.
 * @param {Array<Record<string, any>>} list
 * @param {Record<string, any>} raw
 */
export function addToLibrary(list, raw) {
    const entries = Array.isArray(list) ? list : [];
    const entry = normalizeEntry(raw);
    const key = entryKey(entry);
    if (key && entries.some(existing => entryKey(existing) === key)) {
        return { list: entries, added: 0, skipped: 1, entry };
    }
    return { list: [...entries, entry], added: 1, skipped: 0, entry };
}

/**
 * Remove by id; membership only — the file on disk is never touched.
 * @param {Array<Record<string, any>>} list
 * @param {string} id
 */
export function removeFromLibrary(list, id) {
    const entries = Array.isArray(list) ? list : [];
    const next = entries.filter(entry => entry.id !== id);
    return { list: next, removed: entries.length - next.length };
}

/**
 * Patch an entry (re-normalized so bad values fall back to defaults).
 * @param {Array<Record<string, any>>} list
 * @param {string} id
 * @param {Record<string, any>} patch
 */
export function updateEntry(list, id, patch) {
    const entries = Array.isArray(list) ? list : [];
    const index = entries.findIndex(entry => entry.id === id);
    if (index === -1) return { list: entries, updated: 0 };
    const next = [...entries];
    next[index] = normalizeEntry({ ...entries[index], ...patch, id });
    return { list: next, updated: 1 };
}

/**
 * Map a model-rated effect (1-10) to a strength for a library entry.
 *  - tunable:  min + (max - min) * (effect / 10), clamped to [0, 2].
 *    User example: min 0.2, max 0.6, effect 6 -> 0.44.
 *  - fixed:    the entry's own strength.
 * Missing/unparseable effect on a tunable entry -> 5 (midpoint).
 * @param {Record<string, any>} entry
 * @param {number|undefined} [effect] 1-10 scale
 */
export function mapStrength(entry, effect) {
    if (!entry) return 1;
    if (!entry.tunable) {
        return round3(clampStrength(Number.isFinite(Number(entry.strength)) ? Number(entry.strength) : 1));
    }
    let rating = Number(effect);
    if (!Number.isFinite(rating)) rating = 5;
    rating = Math.min(10, Math.max(1, Math.round(rating)));
    const lo = Math.min(Number(entry.min) || 0, Number.isFinite(Number(entry.max)) ? Number(entry.max) : 1);
    const hi = Math.max(Number(entry.min) || 0, Number.isFinite(Number(entry.max)) ? Number(entry.max) : 1);
    return round3(clampStrength(lo + (hi - lo) * (rating / 10)));
}

/**
 * Validation for the library board. `no-when` excludes an entry from the
 * model-visible Tier 1 index until the user writes one; `no-keywords` marks
 * a gap the UI should flag.
 * @param {Record<string, any>} entry
 */
export function validateEntry(entry) {
    const problems = [];
    if (!String(entry?.path || '').trim()) problems.push('no-path');
    if (entry?.status === 'missing') problems.push('missing-file');
    if (!String(entry?.when || '').trim()) problems.push('no-when');
    if (entry?.tunable && !(Number(entry.min) <= Number(entry.max))) problems.push('min-max');
    if (entry?.tunable && resolveKeywords(entry).coverage === 'gap') problems.push('no-keywords');
    return { ok: problems.length === 0, problems };
}

/**
 * Filter enabled entries for a SillyAtelierListLoras tool call.
 * `subset` matches categories/name/when/what; `query` is free text over the
 * same fields plus keywords.
 * @param {Array<Record<string, any>>} list
 * @param {{subset?: string, query?: string}} filter
 */
export function filterForSubset(list, filter = {}) {
    const subset = String(filter.subset || '').trim().toLowerCase();
    const query = String(filter.query || '').trim().toLowerCase();
    return (Array.isArray(list) ? list : []).filter(entry => {
        if (!entry?.enabled) return false;
        const haystack = [
            entry.name,
            ...(entry.categories || []),
            ...(entry.groups || []),
            entry.when,
            entry.what,
            ...(entry.keywords || []),
        ].join(' ').toLowerCase();
        if (subset && !haystack.includes(subset)) return false;
        if (query && !haystack.includes(query)) return false;
        return true;
    });
}

/**
 * Map curation-round selections to workflow stack entries.
 * `selections`: [{entry, effect}] — entry is a library entry, effect is the
 * model's 1-10 rating (used for tunable entries only). `resolveName(path)`
 * returns the ComfyUI-relative name ('' when the path resolves to nothing).
 * Disabled entries and unresolvable paths are skipped; keywords come from
 * the shared resolveKeywords chain.
 * @param {Array<{entry?: Record<string, any>, effect?: number}>} selections
 * @param {(path: string) => string} resolveName
 */
export function libraryStackEntries(selections, resolveName) {
    const out = [];
    for (const sel of Array.isArray(selections) ? selections : []) {
        const entry = sel?.entry;
        if (!entry || entry.enabled === false || entry.status === 'missing') continue;
        const name = typeof resolveName === 'function' ? String(resolveName(entry.path) || '') : '';
        if (!name) continue;
        const keywords = resolveKeywords(entry).keywords;
        out.push({
            keyword: keywords[0] || '',
            name,
            weight: mapStrength(entry, sel.effect),
        });
    }
    return out;
}

const LORA_EXT_RE = /\.(safetensors|ckpt|pt|pth|bin|gguf)$/i;

/**
 * Turn what the user typed for a manual library entry into the path the
 * library stores. Relative paths stay relative (normalized, forward slashes);
 * an absolute path is reduced to its ComfyUI-relative name when `resolveName`
 * can do so (a configured LoRA root, or the /models/loras/ and /loras/ suffix
 * heuristics). Falls back to the normalized input when no relative form is
 * possible.
 * @param {string} rawPath
 * @param {(rawPath: string) => string} [resolveName] charlora.resolveEntryName
 * @returns {string}
 */
export function sanitizeLoraPath(rawPath, resolveName) {
    const normalized = String(rawPath ?? '').replace(/\\/g, '/').replace(/\/{2,}/g, '/').trim();
    if (!normalized) {
        return '';
    }
    const absolute = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/');
    if (!absolute) {
        return normalized.replace(/^\.\//, '');
    }
    if (typeof resolveName === 'function') {
        const resolved = String(resolveName(normalized) || '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
        if (resolved && !/^[a-zA-Z]:\//.test(resolved) && !resolved.startsWith('/')) {
            return resolved.replace(/^\.\//, '');
        }
    }
    return normalized;
}

/**
 * Build a library entry from the manual-add form (path, keyword, description).
 * Same shape and defaults as poolItemToEntry(); `when` stays empty until the
 * user writes it, keyword becomes the user keyword override and description
 * seeds `what`.
 * @param {{path?: string, keywords?: string|string[], description?: string}} input
 * @param {(rawPath: string) => string} [resolveName] charlora.resolveEntryName
 * @returns {Record<string, any>}
 */
export function manualEntryFrom(input, resolveName) {
    const rawPath = String(input?.path ?? '').trim();
    if (!rawPath) {
        throw new Error('a LoRA path is required');
    }
    const path = sanitizeLoraPath(rawPath, resolveName);
    const base = path.split('/').pop() || path;
    const name = base.replace(LORA_EXT_RE, '') || 'unnamed';
    const keywords = Array.isArray(input?.keywords)
        ? input.keywords.map((/** @type {any} */ k) => String(k).trim()).filter(Boolean)
        : String(input?.keywords ?? '').split(/[,;\n]+/).map((k) => k.trim()).filter(Boolean);
    return normalizeEntry({
        name,
        path,
        what: String(input?.description ?? '').trim(),
        keywords,
    });
}

/**
 * Map one item of the lora-manager pool (GET /api/lm/loras/list -> items[])
 * into a library entry. Civitai contributes keywords only (`trainedWords`);
 * its prose is ignored here — the persisted lora-manager `notes` field seeds
 * `what` (both are user-written), and `when` stays empty until the user
 * writes or drafts it.
 * @param {Record<string, any>} item
 * @returns {Record<string, any>}
 */
export function poolItemToEntry(item) {
    const filePath = String(item?.file_path || '').trim();
    const fromName = String(item?.model_name || item?.file_name || '').trim()
        || filePath.split(/[\\/]/).pop()?.replace(/\.(safetensors|ckpt|pt|bin)$/i, '')
        || 'unnamed';
    const trained = Array.isArray(item?.civitai?.trainedWords)
        ? item.civitai.trainedWords.map((/** @type {any} */ k) => String(k)).filter(Boolean)
        : [];
    return normalizeEntry({
        name: fromName,
        path: filePath,
        categories: Array.isArray(item?.tags) ? item.tags.map((/** @type {any} */ t) => String(t)).filter(Boolean) : [],
        civitai: trained.length ? { trainedWords: trained } : null,
        what: String(item?.notes || '').trim(),
    });
}

/**
 * Validate model-picked LoRA names (from a LoRAs segment or a curation round)
 * against the library. The locked contract:
 *  - unknown / disabled / path-less names drop with a warning;
 *  - duplicate names keep the FIRST pick;
 *  - tunable entries keep a clamped 1-10 effect; a missing effect stays
 *    undefined and mapStrength() defaults it to 5 (midpoint);
 *  - fixed entries never carry an effect (their own `strength` wins).
 * @param {Array<{name?: string, effect?: number}>} picks
 * @param {Array<Record<string, any>>} library
 * @returns {{selections: Array<{entry: Record<string, any>, effect: number|undefined}>, warnings: string[]}}
 */
export function validateLoraSelections(picks, library) {
    const entries = Array.isArray(library) ? library : [];
    /** @type {Array<{entry: Record<string, any>, effect: number|undefined}>} */
    const selections = [];
    /** @type {string[]} */
    const warnings = [];
    const seen = new Set();
    for (const pick of Array.isArray(picks) ? picks : []) {
        const name = String(pick?.name || '').trim();
        if (!name) {
            continue;
        }
        const key = name.toLowerCase();
        if (seen.has(key)) {
            continue;
        }
        const entry = entries.find((candidate) => String(candidate?.name || '').trim().toLowerCase() === key);
        if (!entry) {
            warnings.push(`unknown LoRA "${name}" — dropped`);
            continue;
        }
        seen.add(key);
        if (entry.enabled === false) {
            warnings.push(`"${name}" is disabled — dropped`);
            continue;
        }
        if (!String(entry.path || '').trim()) {
            warnings.push(`"${name}" has no path — dropped`);
            continue;
        }
        if (entry.status === 'missing') {
            warnings.push(`"${name}" is missing on disk — dropped`);
            continue;
        }
        if (entry.tunable) {
            const effect = Number(pick?.effect);
            selections.push({
                entry,
                effect: Number.isFinite(effect) ? Math.min(10, Math.max(1, Math.round(effect))) : undefined,
            });
            continue;
        }
        selections.push({ entry, effect: undefined });
    }
    return { selections, warnings };
}

/**
 * Machine-derived refresh of one library entry against a fresh pool item.
 *
 * Only derived fields are touched: categories (lora-manager tags), the Civitai
 * trainedWords passthrough, and `what` — re-seeded from notes ONLY while the
 * user has not written one. User fields (when, keywords override, strength
 * policy, enabled, status) are never overwritten here; status is handled by
 * rescanLibrary. Returns null when the entry already matches the pool.
 * @param {Record<string, any>} entry
 * @param {Record<string, any>} item raw /api/lm/loras/list item
 * @returns {Record<string, any>|null}
 */
export function refreshEntryFromPool(entry, item) {
    /** @type {Record<string, any>} */
    const patch = {};
    if (Array.isArray(item?.tags)) {
        const categories = item.tags.map((/** @type {any} */ t) => String(t)).filter(Boolean);
        const current = Array.isArray(entry?.categories) ? entry.categories : [];
        if (categories.join('\u0001') !== current.join('\u0001')) {
            patch.categories = categories;
        }
    }
    const trained = Array.isArray(item?.civitai?.trainedWords)
        ? item.civitai.trainedWords.map((/** @type {any} */ k) => String(k)).filter(Boolean)
        : [];
    const oldTrained = Array.isArray(entry?.civitai?.trainedWords) ? entry.civitai.trainedWords : [];
    if (trained.length && trained.join('\u0001') !== oldTrained.join('\u0001')) {
        patch.civitai = { trainedWords: trained };
    }
    const notes = String(item?.notes || '').trim();
    if (notes && !String(entry?.what || '').trim()) {
        patch.what = notes;
    }
    return Object.keys(patch).length ? patch : null;
}

/**
 * Full disk rescan against the lora-manager pool:
 *  - every library entry whose file is gone is marked status 'missing'
 *    (and recovers to 'ready' when the file is back),
 *  - every present entry gets its derived fields refreshed (refreshEntryFromPool),
 *  - pool files not in the library become add candidates.
 * Entries are never removed and user-written fields are never touched.
 * @param {Array<Record<string, any>>} list
 * @param {Array<Record<string, any>>} poolItems raw /api/lm/loras/list items
 */
export function rescanLibrary(list, poolItems) {
    const entries = Array.isArray(list) ? list : [];
    const items = Array.isArray(poolItems) ? poolItems : [];
    /** @type {Map<string, Record<string, any>>} */
    const byKey = new Map();
    for (const item of items) {
        const key = String(item?.file_path || '').replace(/[\\/]+/g, '/').toLowerCase();
        if (key) {
            byKey.set(key, item);
        }
    }
    /** @type {Array<Record<string, any>>} */
    let next = entries;
    const updatedIds = [];
    const missingIds = [];
    const recoveredIds = [];
    const mark = (/** @type {string} */ id, /** @type {Record<string, any>} */ patch) => {
        next = next.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
    };
    for (const entry of entries) {
        const key = String(entry.path || '').replace(/[\\/]+/g, '/').toLowerCase();
        const item = key ? byKey.get(key) : undefined;
        if (!item) {
            if (entry.status !== 'missing') {
                mark(entry.id, { status: 'missing' });
                missingIds.push(entry.id);
            }
            continue;
        }
        const refresh = refreshEntryFromPool(entry, item);
        if (refresh) {
            mark(entry.id, { ...refresh, status: 'ready' });
            updatedIds.push(entry.id);
        }
        else if (entry.status === 'missing') {
            mark(entry.id, { status: 'ready' });
            recoveredIds.push(entry.id);
        }
    }
    const known = new Set(entries.map((entry) => entryKey(entry)));
    const newCandidates = items
        .map((item) => poolItemToEntry(item))
        .filter((entry) => entry.path && !known.has(entryKey(entry)));
    return { list: next, newCandidates, updatedIds, missingIds, recoveredIds };
}