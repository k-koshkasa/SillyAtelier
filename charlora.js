/*
 * charlora.js — per-character + always-on LoRA machinery, absorbed wholesale
 * from SillyTavern-CharacterLoRA (now retired; this extension owns it).
 *
 * Card data (data.extensions.character_lora), the settings key
 * (extension_settings.character_lora) and the character-editor UI are
 * unchanged, so existing cards and settings round-trip with zero migration.
 *
 * SillyAtelier calls applyLoraToWorkflow at graph-build time with the merged
 * stack (always-on roots -> character entries -> library selections). There is
 * no global `window.fetch` hook: the build-time pass is the only injection path.
 *
 * The PURE-LOGIC block below is sliced out by test/charlora.test.mjs.
 */

import { eventSource, event_types, getRequestHeaders, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { SETTINGS_KEY, LEGACY_SETTINGS_KEY } from './config.js';
import { resolveKeywords } from './lora-keywords.js';
import { createCharloraEditor } from './charlora-editor-ui.js';

const MODULE_NAME = 'character_lora';
const DATA_KEY = 'character_lora';
const IS_WINDOWS = /Windows/i.test(globalThis.navigator?.userAgent || '');

// ============================ PURE-LOGIC-START ============================
// No SillyTavern/global dependencies in this block; it is also used by the test harness.

const LORA_EXTENSIONS = ['.safetensors', '.ckpt', '.pt', '.pth', '.bin', '.gguf'];

function posixPath(value) {
    return String(value == null ? '' : value).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/**
 * Turn whatever the user pasted into the name ComfyUI's LoraLoader expects.
 * ComfyUI runs lora_name through folder_paths.get_full_path(), which strips any
 * drive/root prefix, so absolute paths never resolve: only paths relative to a
 * configured "loras" search folder work.
 *
 * @param {string} rawPath absolute or relative path
 * @param {string[]} roots configured loras directories
 * @returns {{name: string, absolute: boolean, outsideRoots: boolean}}
 */
function resolveLoraNameFrom(rawPath, roots) {
    const p = posixPath(String(rawPath || '').trim());
    if (!p) {
        return { name: '', absolute: false, outsideRoots: false };
    }

    const absolute = /^[a-zA-Z]:\//.test(p) || p.startsWith('/');
    if (!absolute) {
        return { name: p.replace(/^\.\//, ''), absolute: false, outsideRoots: false };
    }

    const normalized = p.toLowerCase();
    for (const root of roots || []) {
        const clean = posixPath(root).replace(/\/+$/, '');
        if (!clean) {
            continue;
        }
        if (normalized === clean.toLowerCase()) {
            continue;
        }
        if (normalized.startsWith(clean.toLowerCase() + '/')) {
            return { name: p.slice(clean.length + 1), absolute: true, outsideRoots: false };
        }
    }

    const marked = p.match(/\/models\/loras\/(.+)$/i) || p.match(/\/loras?\/([^/].*)$/i);
    if (marked) {
        return { name: marked[1], absolute: true, outsideRoots: false };
    }

    return { name: p, absolute: true, outsideRoots: true };
}

/**
 * ComfyUI validates lora_name against folder_paths.get_filename_list(), which
 * uses native separators. On Windows that means backslashes, so a forward-slash
 * "krea/Anatomy/x.safetensors" is rejected even though it would resolve.
 */
function comfySeparator(rawPath, isWindows) {
    const raw = String(rawPath == null ? '' : rawPath);
    if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.includes('\\')) {
        return '\\';
    }
    return isWindows ? '\\' : '/';
}

function toComfyName(name, rawPath, isWindows) {
    const separator = comfySeparator(rawPath, isWindows);
    return String(name || '').replace(/[\\/]+/g, separator);
}

function isWorkflowLink(value) {
    return Array.isArray(value)
        && value.length === 2
        && typeof value[0] === 'string'
        && Number.isInteger(value[1]);
}

function uniqueNodeId(workflow, base) {
    if (!workflow[base]) {
        return base;
    }
    let n = 2;
    while (workflow[`${base}_${n}`]) {
        n += 1;
    }
    return `${base}_${n}`;
}

/**
 * Find the model/clip outputs a LoRA should be attached to.
 * Handles checkpoint-based workflows and separate UNET + CLIP loader workflows
 * (Flux/Krea style).
 */
function findModelSources(workflow) {
    let model = null;
    let clip = null;

    for (const [id, node] of Object.entries(workflow)) {
        if (/^CheckpointLoader/i.test(String(node?.class_type || ''))) {
            return { model: [id, 0], clip: [id, 1] };
        }
    }

    for (const [id, node] of Object.entries(workflow)) {
        const type = String(node?.class_type || '');
        if (!model && /^(UNETLoader|UnetLoaderGGUF|UNETLoaderGGUF)/i.test(type)) {
            model = [id, 0];
        }
        if (!clip && /^(CLIPLoader|DualCLIPLoader|TripleCLIPLoader)/i.test(type)) {
            clip = [id, 0];
        }
    }

    return { model, clip };
}

/**
 * Splice one LoRA node per entry between the model/clip source and everything
 * that consumed it. Returns true when the workflow was modified.
 *
 * Node choice follows the pipeline shape: checkpoint workflows (SD1.5/SDXL) get
 * LoraLoader so text-encoder weights apply too, while split pipelines
 * (UNETLoader + CLIPLoader, i.e. Krea2/Flux) get LoraLoaderModelOnly — their
 * LoRAs hold diffusion_model weights only, so cloning the text encoder is pure
 * overhead and a needless cache miss.
 *
 * @param {Record<string, any>} workflow ComfyUI API-format graph, mutated in place.
 * @param {Array<{keyword?: string, name: string, weight?: number, from_root?: boolean}>} entries
 *      Resolved stack, bottom-first; entries whose name already exists in the
 *      graph are skipped (see the dedup above).
 * @returns {boolean} true when the workflow was modified.
 */
function applyLoraToWorkflow(workflow, entries) {
    if (!workflow || typeof workflow !== 'object') {
        return false;
    }
    const usable = (entries || []).filter(entry => entry && entry.name);
    if (!usable.length) {
        return false;
    }

    // Existing-node dedup: a LoRA already present in the workflow (from an
    // earlier injection pass, e.g. the same stack applied twice) is never
    // stacked a second time, because stacking the same file twice doubles its
    // effective strength. Names compare across
    // separators: ComfyUI resolves "a/b.safetensors" and "a\b.safetensors" to
    // one file.
    const present = new Set();
    for (const node of Object.values(workflow)) {
        const loraName = node?.inputs?.lora_name;
        if (typeof loraName === 'string' && /^LoraLoader/i.test(String(node?.class_type || ''))) {
            present.add(loraName.replace(/[\\/]+/g, '/').toLowerCase());
        }
    }
    const stack = usable.filter((entry) => {
        const key = String(entry.name).replace(/[\\/]+/g, '/').toLowerCase();
        return !present.has(key);
    });
    if (!stack.length) {
        return false;
    }

    const { model, clip } = findModelSources(workflow);
    if (!model) {
        console.warn('[Character LoRA] workflow has no recognisable model loader; LoRA skipped.');
        return false;
    }

    const clipSharesModel = Boolean(clip && clip[0] === model[0]);
    let parentModel = model;
    let parentClip = clipSharesModel ? clip : null;
    const created = [];

    stack.forEach((entry, index) => {
        const id = uniqueNodeId(workflow, `charlora_${index + 1}`);
        const strength = Number.isFinite(Number(entry.weight)) ? Number(entry.weight) : 1;
        // Record<string, any>: the checkpoint branch below adds clip /
        // strength_clip keys that the LoraLoaderModelOnly initializer lacks.
        /** @type {Record<string, any>} */
        const inputs = {
            model: parentModel,
            lora_name: entry.name,
            strength_model: strength,
        };
        let classType = 'LoraLoaderModelOnly';
        if (parentClip) {
            classType = 'LoraLoader';
            inputs.clip = parentClip;
            inputs.strength_clip = strength;
        }
        workflow[id] = {
            class_type: classType,
            inputs,
            _meta: {
                title: entry.from_root
                    ? `Always-on LoRA: ${entry.keyword || entry.name}`
                    : `Character LoRA: ${entry.keyword || entry.name}`,
            },
        };
        parentModel = [id, 0];
        if (parentClip) {
            parentClip = [id, 1];
        }
        created.push(id);
    });

    for (const [id, node] of Object.entries(workflow)) {
        if (created.includes(id)) {
            continue;
        }
        const inputs = node?.inputs;
        if (!inputs || typeof inputs !== 'object') {
            continue;
        }
        for (const [key, value] of Object.entries(inputs)) {
            if (!isWorkflowLink(value)) {
                continue;
            }
            if (model && value[0] === model[0] && value[1] === model[1]) {
                inputs[key] = parentModel;
            } else if (clip && parentClip && value[0] === clip[0] && value[1] === clip[1]) {
                inputs[key] = parentClip;
            }
        }
    }

    return true;
}

/** True only for explicit truthy spellings of the persona-lock segment. */
function parsePersonaLock(value) {
    return /^(lock|persona|identity|yes|true|1)$/i.test(String(value ?? '').trim());
}

/**
 * Bulk LoRA entry: one line per LoRA, 'path | trigger word(s) | weight | lock'.
 * Trigger, weight and lock are optional; everything after an empty segment ignored.
 * The lock segment marks an identity LoRA: its keyword is how the prompt-writing
 * model must refer to the character (see the persona bridge below).
 */
function parseBulkLine(line) {
    const parts = String(line ?? '').split('|');
    const path = String(parts[0] ?? '').trim();
    if (!path) {
        return null;
    }
    const keyword = String(parts[1] ?? '').trim();
    let weight = 1;
    if (parts.length > 2 && String(parts[2]).trim() !== '') {
        const parsedWeight = Number.parseFloat(parts[2]);
        if (Number.isFinite(parsedWeight)) {
            weight = parsedWeight;
        }
    }
    const personaLock = parts.length > 3 && parsePersonaLock(parts[3]);
    return { enabled: true, keyword, path, weight, persona_lock: personaLock };
}

function parseBulkLines(text) {
    /** @type {Array<{enabled: boolean, keyword: string, path: string, weight: number, persona_lock: boolean}>} */
    const lines = [];
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const parsed = parseBulkLine(line);
        if (parsed) {
            lines.push(parsed);
        }
    }
    return lines;
}

function bulkEntryKey(path) {
    return posixPath(path).toLowerCase();
}

/**
 * Merge pasted entries into a card's existing list, skipping duplicates
 * (paths compare case- and separator-insensitively).
 */
function normalizeEntry(entry) {
    return {
        enabled: entry?.enabled !== false,
        keyword: String(entry?.keyword ?? ''),
        path: String(entry?.path ?? ''),
        weight: Number.isFinite(Number(entry?.weight)) ? Number(entry.weight) : 1,
        persona_lock: entry?.persona_lock === true || parsePersonaLock(entry?.persona_lock),
    };
}

function mergeBulkEntries(existing, parsedLines) {
    const entries = (existing || []).map(entry => normalizeEntry(entry));
    const keys = new Set(entries.map(entry => bulkEntryKey(entry.path)).filter(key => key));
    let added = 0;
    let skipped = 0;
    for (const parsed of parsedLines || []) {
        const key = bulkEntryKey(parsed.path);
        if (key && keys.has(key)) {
            skipped += 1;
            continue;
        }
        if (key) {
            keys.add(key);
        }
        entries.push(parsed);
        added += 1;
    }
    return { entries, added, skipped };
}

/**
 * Merge stack tiers bottom-first (always-on roots, character entries,
 * library selections), dropping duplicates by resolved name — stacking the
 * same file twice doubles its effective strength. First occurrence wins, so
 * user-set always-on weights beat model-selected duplicates.
 * @param {Array<Array<any>>} tiers
 * @returns {Array<any>}
 */
function mergeLoraStack(tiers) {
    const seen = new Set();
    const out = [];
    for (const tier of tiers || []) {
        for (const entry of tier || []) {
            const key = String(entry?.name || '').replace(/[\\/]+/g, '/').toLowerCase();
            if (!key || seen.has(key)) {
                continue;
            }
            seen.add(key);
            out.push(entry);
        }
    }
    return out;
}

// ---- LoRA database integration (2026-12-16) ----
// The character editor assigns from the curated library
// (extension_settings.sillyatelier.lora_library) instead of hand-typed paths, and
// bulk lines accept library names. Pure resolvers only; the caller injects the
// keyword resolver from lora-keywords.js.

/**
 * Case- and separator-insensitive key for a file path.
 * @param {any} value
 */
function pathKey(value) {
    return posixPath(String(value ?? '')).toLowerCase();
}

/**
 * True when a library entry carries a group tag (case-insensitive).
 * @param {Record<string, any>} entry
 * @param {string} group
 */
function hasGroup(entry, group) {
    const wanted = String(group ?? '').trim().toLowerCase();
    if (!wanted) {
        return false;
    }
    return (Array.isArray(entry?.groups) ? entry.groups : [])
        .some((tag) => String(tag ?? '').trim().toLowerCase() === wanted);
}

/**
 * Match a typed token against the library. Priority: exact name, exact path,
 * path basename, then a substring of the name (first match wins). Returns
 * {entry, matchedBy} or null — a bare name that matches nothing stays
 * unresolved; it is never guessed.
 * @param {Array<Record<string, any>>} library
 * @param {string} token
 */
function findLibraryEntry(library, token) {
    const typed = String(token ?? '').trim();
    if (!typed) {
        return null;
    }
    const entries = (Array.isArray(library) ? library : []).filter((entry) => entry && String(entry.path ?? '').trim());
    const typedLow = typed.toLowerCase();
    for (const entry of entries) {
        if (String(entry.name ?? '').trim().toLowerCase() === typedLow) {
            return { entry, matchedBy: 'name' };
        }
    }
    const typedKey = pathKey(typed);
    for (const entry of entries) {
        if (pathKey(entry.path) === typedKey) {
            return { entry, matchedBy: 'path' };
        }
    }
    const typedBase = typedKey.split('/').pop();
    if (typedBase) {
        for (const entry of entries) {
            if (pathKey(entry.path).split('/').pop() === typedBase) {
                return { entry, matchedBy: 'basename' };
            }
        }
    }
    for (const entry of entries) {
        if (String(entry.name ?? '').trim().toLowerCase().includes(typedLow)) {
            return { entry, matchedBy: 'partial' };
        }
    }
    return null;
}

/**
 * True when a token looks like a file path rather than a bare name.
 * @param {string} token
 */
function looksLikePath(token) {
    const text = String(token ?? '').trim();
    return text.includes('/') || text.includes('\\') || /\.(safetensors|ckpt|pt|pth|bin|gguf)$/i.test(text);
}

/**
 * Derive a character-card entry from a library entry: the path from the
 * library, the trigger from the shared keyword chain, and the identity lock
 * pre-set when the entry carries the Identity group tag.
 * @param {Record<string, any>} libraryEntry
 * @param {(entry: Record<string, any>) => string} [resolveKeyword]
 */
function entryFromLibrary(libraryEntry, resolveKeyword) {
    const keyword = typeof resolveKeyword === 'function' ? String(resolveKeyword(libraryEntry) || '') : '';
    return {
        enabled: true,
        keyword,
        path: String(libraryEntry?.path ?? ''),
        weight: 1,
        persona_lock: hasGroup(libraryEntry, 'Identity'),
    };
}

/**
 * Resolve a bulk paste against the library — the retired extension's
 * "path | trigger | weight | lock" format, where the first segment may now be
 * a library name, path or basename. Tokens that match nothing but look like
 * paths pass through unchanged (old cards and root lists keep working);
 * bare unmatched names are reported, never guessed.
 * @param {Array<Record<string, any>>} library
 * @param {string} text
 * @param {(entry: Record<string, any>) => string} [resolveKeyword]
 */
function resolveBulkText(library, text, resolveKeyword) {
    const lines = parseBulkLines(text);
    const entries = [];
    const unresolved = [];
    const resolved = [];
    for (const line of lines) {
        const hit = findLibraryEntry(library, line.path);
        if (hit) {
            const libraryEntry = hit.entry;
            const keyword = String(line.keyword ?? '').trim()
                || (typeof resolveKeyword === 'function' ? String(resolveKeyword(libraryEntry) || '') : '');
            entries.push({
                enabled: true,
                keyword,
                path: String(libraryEntry.path),
                weight: line.weight,
                persona_lock: line.persona_lock || hasGroup(libraryEntry, 'Identity'),
            });
            resolved.push({ name: String(libraryEntry.name ?? ''), matchedBy: hit.matchedBy });
            continue;
        }
        if (looksLikePath(line.path)) {
            entries.push({ ...line });
            resolved.push({ name: line.path, matchedBy: 'raw' });
            continue;
        }
        unresolved.push(line.path);
    }
    return { entries, unresolved, resolved };
}

/**
 * Tag library entries with the Identity group (no duplicates,
 * case-insensitive). Assigning a persona-locked LoRA to a character card
 * marks that LoRA as an identity LoRA in the database, so the picker and the
 * board can sort it.
 * @param {Array<Record<string, any>>} library
 * @param {string[]} pathTokens paths of the persona-locked card entries
 */
function addIdentityGroups(library, pathTokens) {
    const list = Array.isArray(library) ? library : [];
    const keys = new Set((pathTokens || []).map((token) => pathKey(token)).filter(Boolean));
    if (!keys.size) {
        return { list, changed: [] };
    }
    const changed = /** @type {string[]} */ ([]);
    const next = list.map((entry) => {
        if (!entry || !keys.has(pathKey(entry.path)) || hasGroup(entry, 'Identity')) {
            return entry;
        }
        changed.push(String(entry.name ?? entry.path ?? ''));
        return { ...entry, groups: [...(Array.isArray(entry.groups) ? entry.groups : []), 'Identity'] };
    });
    return { list: next, changed };
}

// ============================= PURE-LOGIC-END =============================

function settings() {
    if (!extension_settings[MODULE_NAME] || typeof extension_settings[MODULE_NAME] !== 'object') {
        extension_settings[MODULE_NAME] = { lora_root: '', separator: ', ', root_loras: '' };
    }
    const store = extension_settings[MODULE_NAME];
    if (typeof store.lora_root !== 'string') {
        store.lora_root = '';
    }
    if (typeof store.separator !== 'string') {
        store.separator = ', ';
    }
    if (typeof store.root_loras !== 'string') {
        store.root_loras = '';
    }
    return store;
}

/**
 * Root LoRAs: LoRAs that are applied to EVERY image, with their own strength,
 * regardless of which character the picture is of — style LoRAs, a global
 * upscaler-style detail LoRA, a shared anatomy LoRA.
 *
 * They are stored as text (one `path | trigger | weight` line each, the same
 * syntax as the bulk paste) and resolved on use, so the textarea round-trips
 * exactly what the user typed. A root entry is never an identity entry: its
 * trigger is prepended like any other keyword, but it cannot become the name of
 * a character.
 * @returns {Array<any>} resolved entries with `name` (what ComfyUI wants)
 */
function rootLoraEntries() {
    // Name resolution runs through the library like everywhere else; a root
    // line that is a raw path simply passes through unchanged.
    const resolved = resolveBulkText(loraLibrary(), settings().root_loras, resolveKeywordOf).entries;
    return entriesFromData({
        enabled: true,
        entries: resolved.map(entry => ({ ...entry, persona_lock: false })),
    }).map((/** @type {any} */ entry) => ({ ...entry, from_root: true }));
}

/** Trigger words of the always-on LoRAs, in the order they are stacked. @returns {string[]} */
function rootLoraKeywords() {
    return rootLoraEntries()
        .map(entry => String(entry.keyword || '').trim())
        .filter(Boolean);
}

function loraRoots() {
    return String(settings().lora_root || '')
        .split(/[;\n]/)
        .map(root => posixPath(root.trim()).replace(/\/+$/, ''))
        .filter(Boolean);
}

/**
 * The curated LoRA library, owned by index.js
 * (extension_settings.sillyatelier.lora_library). Read-only here except for
 * Identity tagging, which writes back through the same store and notifies the
 * open board via a window event. The pre-release key is read as a fallback
 * until index.js migrates it on load.
 * @returns {Array<Record<string, any>>}
 */
function loraLibrary() {
    const root = /** @type {Record<string, any>} */ (extension_settings);
    const store = root?.[SETTINGS_KEY] ?? root?.[LEGACY_SETTINGS_KEY];
    return store && Array.isArray(store.lora_library) ? store.lora_library : [];
}

/** First keyword of a library entry through the shared resolution chain. */
function resolveKeywordOf(entry) {
    try {
        const keywords = resolveKeywords(entry).keywords;
        return keywords.length ? keywords[0] : '';
    } catch (error) {
        console.warn('[Character LoRA] keyword resolution failed', error);
        return '';
    }
}

/**
 * After a card save: every persona-locked entry tags its library entry with
 * the Identity group, so the database knows which LoRAs are identities and
 * the picker/board can sort them. Membership metadata only — the user can
 * still edit the tags on the board.
 * @param {Array<any>} entries the saved card entries
 */
function tagIdentityLoRAs(entries) {
    const paths = (entries || [])
        .filter((/** @type {any} */ entry) => entry && entry.persona_lock === true && String(entry.path || '').trim())
        .map(entry => String(entry.path));
    if (!paths.length) {
        return;
    }
    const library = loraLibrary();
    if (!library.length) {
        return;
    }
    const result = addIdentityGroups(library, paths);
    if (!result.changed.length) {
        return;
    }
    const root = /** @type {Record<string, any>} */ (extension_settings);
    const store = root[SETTINGS_KEY] ?? root[LEGACY_SETTINGS_KEY];
    if (store) {
        store.lora_library = result.list;
    }
    saveSettingsDebounced();
    console.log(`[Character LoRA] tagged ${result.changed.length} library entr(ies) Identity: ${result.changed.join(', ')}`);
    window.dispatchEvent(new CustomEvent('krea2lora:library-changed'));
}

function defaultCharacterData() {
    return { enabled: true, entries: [] };
}

function characterData(character) {
    // Card payloads arrive in several shapes: ST list-view cards carry their
    // data under `data`, Tavern V3 responses from /api/characters/get nest
    // it under `character`, and plain V2 responses under the root.
    const raw = character?.data?.extensions?.[DATA_KEY]
        ?? character?.character?.extensions?.[DATA_KEY]
        ?? character?.extensions?.[DATA_KEY];
    if (!raw || typeof raw !== 'object') {
        return defaultCharacterData();
    }
    return {
        enabled: raw.enabled !== false,
        entries: Array.isArray(raw.entries) ? raw.entries.map(normalizeEntry) : [],
    };
}

function editedCharacter() {
    try {
        const context = getContext();
        const id = Number(context?.characterId);
        if (!Number.isFinite(id) || id < 0) {
            return null;
        }
        return context.characters?.[id] ?? null;
    } catch (error) {
        console.error('[Character LoRA] could not read the edited character', error);
        return null;
    }
}

/** Character an image is being generated for (handles group chats). */
function imageCharacter() {
    try {
        const context = getContext();
        if (context?.groupId) {
            const chat = Array.isArray(context.chat) ? context.chat : [];
            for (let i = chat.length - 1; i >= 0; i -= 1) {
                const message = chat[i];
                if (!message || message.is_user || message.is_system) {
                    continue;
                }
                const member = (context.characters || []).find(c => c?.name === message.name);
                if (member) {
                    return member;
                }
            }
            return null;
        }
        const id = Number(context?.characterId);
        if (!Number.isFinite(id) || id < 0) {
            return null;
        }
        return context.characters?.[id] ?? null;
    } catch (error) {
        console.error('[Character LoRA] could not resolve the image character', error);
        return null;
    }
}

function entriesFromData(data) {
    if (!data.enabled) {
        return [];
    }
    return data.entries
        .filter(entry => entry.enabled && entry.path.trim())
        .map(entry => {
            const resolved = resolveLoraNameFrom(entry.path, loraRoots());
            return { ...entry, name: toComfyName(resolved.name, entry.path, IS_WINDOWS), resolved };
        })
        .filter(entry => entry.name);
}

function activeEntries(character) {
    return entriesFromData(characterData(character));
}

/**
 * Resolve a library-style entry path to its ComfyUI name, using the same
 * rules as character entries (roots from settings, Windows separators).
 * @param {string} rawPath
 * @returns {string} '' when the path resolves to nothing
 */
function resolveEntryName(rawPath) {
    const resolved = resolveLoraNameFrom(rawPath, loraRoots());
    return resolved.name ? toComfyName(resolved.name, rawPath, IS_WINDOWS) : '';
}

/**
 * With performance.lazyLoadCharacters enabled, group members (and everyone
 * except the active character) arrive in `context.characters` as shallow
 * stubs — metadata only, no `data.extensions`. A synchronous read then sees
 * zero LoRA entries and silently skips injection, which is exactly why group
 * chats never got their LoRA. When the card is shallow, fetch it from the
 * server once and mirror the result back onto the in-memory member.
 */
const freshCache = new Map(); // avatar -> { at, data }
const FRESH_TTL_MS = 15000;

async function freshCharacterData(character) {
    const data = characterData(character);
    if (data.entries.length || !character || !character.avatar) {
        return data;
    }
    if (!character.shallow && character.data) {
        return data; // full card with no LoRAs: nothing to fetch
    }
    const cached = freshCache.get(character.avatar);
    if (cached && Date.now() - cached.at < FRESH_TTL_MS) {
        return cached.data;
    }
    let result = data;
    try {
        const response = await fetch('/api/characters/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: character.avatar }),
        });
        if (response.ok) {
            const payload = await response.json();
            result = characterData(payload);
            // Mirror the FULL card onto the shallow member, the way ST's own
            // unshallowCharacter does — sibling extensions (SillyAtelier's prompt
            // builder) read description/persona from the same object.
            const full = payload?.data ?? payload?.character?.data ?? payload;
            if (full && typeof full === 'object') {
                character.data = full;
                character.shallow = false;
                if (typeof payload?.description === 'string') {
                    character.description = payload.description;
                }
            }
            syncCardMirror(character, { enabled: result.enabled, entries: result.entries });
        } else {
            console.warn(`[Character LoRA] card refresh rejected with HTTP ${response.status} for ${character.name}`);
        }
    } catch (error) {
        console.warn('[Character LoRA] could not refresh a shallow card', error);
    }
    freshCache.set(character.avatar, { at: Date.now(), data: result });
    return result;
}

/**
 * Bridge for sibling extensions (SillyAtelier): persona-locked entries carry the
 * token the prompt-writing model must use instead of the character's display
 * name. Shallow cards are resolved asynchronously before being reported.
 */
function installBridge() {
    globalThis.characterLora = {
        separator: () => settings().separator || ', ',
        async entries(character) {
            return entriesFromData(await freshCharacterData(character));
        },
        /** [{name, keyword}] for every persona-lock entry, primary character first. */
        /** @param {any[]} characters */
        async personaTokens(characters) {
            const out = [];
            const seen = new Set();
            for (const character of characters || []) {
                if (!character) {
                    continue;
                }
                const entries = await freshCharacterData(character);
                for (const entry of entriesFromData(entries)) {
                    const keyword = String(entry.keyword || '').trim();
                    if (!entry.persona_lock || !keyword) {
                        continue;
                    }
                    const key = keyword.toLowerCase();
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);
                    out.push({ name: String(character.name || ''), keyword });
                }
            }
            return out;
        },
        /** Trigger words of the always-on root LoRAs (style etc.), for prompt builders. */
        rootKeywords: () => rootLoraKeywords(),
    };
}

// ------------------------------- persistence -------------------------------

let saveTimer = null;

/**
 * Keep the in-memory card (and the open editor's hidden json_data input) in sync
 * with a LoRA payload so an editor Save cannot overwrite it with a stale copy.
 */
function syncCardMirror(character, data) {
    character.data = character.data || {};
    character.data.extensions = character.data.extensions || {};
    character.data.extensions[DATA_KEY] = data;

    try {
        if (typeof character.json_data === 'string' && character.json_data.trim().startsWith('{')) {
            const parsed = JSON.parse(character.json_data);
            parsed.data = parsed.data || {};
            parsed.data.extensions = parsed.data.extensions || {};
            parsed.data.extensions[DATA_KEY] = data;
            character.json_data = JSON.stringify(parsed);
            const hidden = document.getElementById('character_json_data');
            if (hidden) {
                hidden.value = character.json_data;
            }
        }
    } catch (error) {
        console.warn('[Character LoRA] could not update json_data', error);
    }
}

async function applyCardData(character, data) {
    if (!character || !character.avatar) {
        return false;
    }
    syncCardMirror(character, data);
    try {
        const response = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                avatar: character.avatar,
                data: { extensions: { [DATA_KEY]: data } },
            }),
        });
        if (!response.ok) {
            return false;
        }
        tagIdentityLoRAs(data.entries);
        return true;
    } catch (error) {
        console.error('[Character LoRA] failed to save a card', error);
        return false;
    }
}

async function persistData(data) {
    const character = editedCharacter();
    if (!character || !character.avatar) {
        setStatus('Save this character first, then set its LoRA.');
        return false;
    }

    syncCardMirror(character, data);

    try {
        const response = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                avatar: character.avatar,
                data: { extensions: { [DATA_KEY]: data } },
            }),
        });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        tagIdentityLoRAs(data.entries);
        return true;
    } catch (error) {
        console.error('[Character LoRA] failed to save to the character card', error);
        setStatus('Could not save to the character card (see console).');
        return false;
    }
}

function scheduleSave() {
    const character = editedCharacter();
    const avatar = character?.avatar;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        const current = editedCharacter();
        if (!avatar || !current || current.avatar !== avatar) {
            return;
        }
        persistData(currentView()).then(() => refreshPreview());
    }, 400);
}

// ---------------------------------- UI ----------------------------------

/** @type {{enabled: boolean, entries: any[]}} */
let view = { enabled: true, entries: [] };
let viewAvatar = null;
/** @type {{element: HTMLElement, refresh: () => void} | null} */
let charloraEditor = null;

function currentView() {
    return {
        enabled: view.enabled !== false,
        entries: view.entries.map(normalizeEntry),
    };
}

function setStatus(text) {
    $('#charlora-status').text(text || '');
}

function refreshPreview() {
    // Status line under the block: path warnings only. The entry cards
    // already carry names, identity badges and warnings; this line exists for
    // the settings-side root edits, where no cards are on screen. It only
    // writes when there is something to check, and clears its own line once
    // the paths are fixed — it never clobbers picker/bulk feedback.
    const warnings = [];
    for (const entry of view.entries) {
        if (!String(entry.path || '').trim()) {
            continue;
        }
        const resolved = resolveLoraNameFrom(entry.path, loraRoots());
        if (resolved.outsideRoots) {
            warnings.push(`${toComfyName(resolved.name, entry.path, IS_WINDOWS)} — not inside a LoRA root; ComfyUI probably cannot find it`);
        }
    }
    const current = String($('#charlora-status').text() || '');
    if (warnings.length) {
        setStatus(`Check: ${warnings.join(' | ')}`);
    } else if (current.startsWith('Check:')) {
        setStatus('');
    }
}

/**
 * Display fields for one card entry — what charlora-editor-ui.js renders.
 * The card data model itself ({enabled, keyword, path, weight, persona_lock})
 * is untouched; this only adds what the UI needs to show.
 * @param {Record<string, any>} entry
 */
function displayEntry(entry) {
    const resolved = resolveLoraNameFrom(entry.path, loraRoots());
    const shown = toComfyName(resolved.name, entry.path, IS_WINDOWS);
    const posix = posixPath(String(entry.path || ''));
    return {
        ...entry,
        displayName: posix ? (posix.split('/').pop() || String(entry.path)) : '',
        resolvedName: shown,
        outsideRoots: Boolean(resolved.outsideRoots),
        inLibrary: Boolean(String(entry.path || '').trim() && findLibraryEntry(loraLibrary(), entry.path)),
    };
}

function editorState() {
    return {
        available: Boolean(editedCharacter()?.avatar),
        enabled: view.enabled !== false,
        entries: view.entries.map(displayEntry),
        library: loraLibrary(),
    };
}

/**
 * The editor UI's write path: every action mutates `view` and schedules the
 * debounced card save, exactly like the old jQuery rows did.
 * @returns {Parameters<typeof createCharloraEditor>[0]['actions']}
 */
function editorActions() {
    const commit = () => scheduleSave();
    return {
        setEnabled: (enabled) => {
            view.enabled = Boolean(enabled);
            commit();
        },
        setEntry: (index, patch) => {
            if (!view.entries[index]) {
                return;
            }
            Object.assign(view.entries[index], patch);
            commit();
        },
        removeEntry: (index) => {
            if (!Number.isInteger(index) || !view.entries[index]) {
                return;
            }
            view.entries.splice(index, 1);
            commit();
        },
        addFromLibrary: (libraryEntry) => {
            const entry = entryFromLibrary(libraryEntry, resolveKeywordOf);
            const key = bulkEntryKey(entry.path);
            if (key && view.entries.some(existing => bulkEntryKey(existing.path) === key)) {
                return { added: false, skipped: true };
            }
            view.entries.push(entry);
            commit();
            return { added: true, skipped: false };
        },
        addManual: () => {
            view.entries.push({ enabled: true, keyword: '', path: '', weight: 1, persona_lock: false });
            commit();
        },
        bulkAdd: (text) => {
            const result = resolveBulkText(loraLibrary(), text, resolveKeywordOf);
            const merged = mergeBulkEntries(view.entries, result.entries);
            view.entries = merged.entries;
            commit();
            return {
                added: merged.added,
                skipped: merged.skipped,
                unresolved: result.unresolved,
                resolved: result.resolved,
            };
        },
        openLibraryBoard: () => {
            window.dispatchEvent(new CustomEvent('krea2lora:open-board'));
        },
    };
}

function refreshFromCharacter() {
    const character = editedCharacter();
    const available = Boolean(character && character.avatar);
    if (available) {
        view = characterData(character);
        viewAvatar = character.avatar;
    } else {
        viewAvatar = null;
    }
    charloraEditor?.refresh();
    refreshPreview();
}

function buildCharacterBlock() {
    if ($('#charlora-block').length || charloraEditor) {
        return;
    }
    const anchor = document.getElementById('character_popup_ok');
    charloraEditor = createCharloraEditor({
        host: anchor?.parentElement ?? document.body,
        before: anchor ?? null,
        getState: editorState,
        actions: editorActions(),
    });
}

function buildSettingsBlock() {
    if ($('#charlora-settings').length) {
        return;
    }

    const html = `
        <div id="charlora-settings" class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Character LoRA (ComfyUI)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <small>
                    Per-character LoRAs live in the character editor &rarr; Advanced Definitions.
                    ComfyUI resolves LoRA files relative to its own loras folders, so an absolute
                    path is converted using the roots below. Put one root per line or separate
                    them with semicolons.
                </small>
                <label for="charlora-root">LoRA root folder(s)</label>
                <textarea id="charlora-root" class="text_pole" rows="2"
                    placeholder="<ComfyUI>/models/loras"></textarea>
                <label for="charlora-separator">Trigger word separator</label>
                <input id="charlora-separator" class="text_pole" placeholder=", ">
                <hr>
                <small>
                    <b>Always-on LoRAs</b> — one LoRA per line as
                    &quot;path | trigger word(s) | strength&quot;. These are spliced into every
                    workflow and their trigger is prepended to every prompt, regardless of the
                    character, so they sit under the character LoRAs (a style LoRA goes here).
                    Trigger and strength are optional.
                </small>
                <textarea id="charlora-root-loras" class="text_pole" rows="3"
                    placeholder="<ComfyUI>/models/loras/style/grain.safetensors | grain style | 0.7"></textarea>
                <small id="charlora-root-status" class="charlora-hint"></small>
                <hr>
                <small>
                    <b>Bulk add</b> — for many subcards at once: paste one LoRA per line as
                    &quot;name | trigger word(s) | weight | lock&quot; (trigger, weight and lock
                    optional). The first segment is matched against the LoRA library by name,
                    path or file name; a raw path also works, and library entries tagged
                    <b>Identity</b> are marked as identity LoRAs automatically. Pick the
                    target cards by name filter + &quot;Select filtered cards&quot; (or tick cards
                    individually below), then &quot;Apply to selected cards&quot;. Duplicate paths are
                    skipped per card, so the same paste can be replayed onto other card sets safely.
                </small>
                <textarea id="charlora-bulk-text" class="text_pole" rows="5" placeholder="anna_identity | anna pose | 0.8 | lock"></textarea>
                <label for="charlora-filter">Filter cards by name (empty = all)</label>
                <input id="charlora-filter" class="text_pole" placeholder="e.g. Anna">
                <div class="flex-container">
                    <div id="charlora-select-all" class="menu_button">Select filtered cards</div>
                    <div id="charlora-clear-bulk" class="menu_button">Clear selection</div>
                    <div id="charlora-apply-bulk" class="menu_button">Apply to selected cards</div>
                </div>
                <div id="charlora-bulk-list"></div>
                <small id="charlora-bulk-status" class="charlora-hint"></small>
            </div>
        </div>`;

    $('#extensions_settings').append(html);

    $('#charlora-root')
        .val(settings().lora_root)
        .on('input', event => {
            settings().lora_root = String(event.target.value);
            saveSettingsDebounced();
            refreshPreview();
        });

    $('#charlora-separator')
        .val(settings().separator)
        .on('input', event => {
            settings().separator = String(event.target.value);
            saveSettingsDebounced();
        });

    // ---- always-on LoRAs (root stack: style, detail, shared anatomy) ----
    const refreshRootStatus = () => {
        const entries = rootLoraEntries();
        const status = $('#charlora-root-status');
        if (!String(settings().root_loras || '').trim()) {
            status.text('No always-on LoRAs.');
            return;
        }
        if (!entries.length) {
            status.text('None of these lines resolved to a LoRA file — check the path and the root folders above.');
            return;
        }
        const parts = entries.map(entry => {
            const shown = entry.name;
            return entry.resolved?.outsideRoots
                ? `${shown} (not inside a LoRA root — ComfyUI probably cannot find it)`
                : `${shown} @ ${Number(entry.weight).toFixed(2)}`;
        });
        const skipped = parseBulkLines(settings().root_loras).length - entries.length;
        status.text(`${entries.length} always-on LoRA(s): ${parts.join(' | ')}${skipped > 0 ? ` — ${skipped} line(s) skipped (no path)` : ''}`);
    };

    $('#charlora-root-loras')
        .val(settings().root_loras)
        .on('input', event => {
            settings().root_loras = String(/** @type {HTMLTextAreaElement} */ (event.target).value);
            saveSettingsDebounced();
            refreshRootStatus();
        });
    refreshRootStatus();

    // ---- bulk add: selection of world cards + one paste applied to all of them ----
    const bulkSelection = new Set();

    const setBulkStatus = (text) => {
        $('#charlora-bulk-status').text(text || '');
    };

    const escapeBulk = (value) => String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const filteredCharacters = () => {
        const filter = String($('#charlora-filter').val() || '').trim().toLowerCase();
        const characters = getContext()?.characters || [];
        return characters.filter(character => {
            if (!character || !character.avatar) {
                return false;
            }
            if (filter && !String(character.name || '').toLowerCase().includes(filter)) {
                return false;
            }
            return true;
        });
    };

    const renderBulkList = () => {
        const container = $('#charlora-bulk-list');
        if (!container.length) {
            return;
        }
        container.empty();
        for (const character of filteredCharacters()) {
            const count = characterData(character).entries.length;
            const row = $('<label class="charlora-bulk-row"></label>');
            const checkbox = $('<input type="checkbox" class="charlora-bulk-check">');
            checkbox.prop('checked', bulkSelection.has(character.avatar));
            checkbox.on('change', function (event) {
                if (event.currentTarget.checked) {
                    bulkSelection.add(character.avatar);
                } else {
                    bulkSelection.delete(character.avatar);
                }
            });
            checkbox.appendTo(row);
            $(`<span class="charlora-bulk-name">${escapeBulk(character.name || '?')} — ${count} LoRA entry/entries</span>`).appendTo(row);
            row.appendTo(container);
        }
    };

    $('#charlora-filter').on('input', () => renderBulkList());

    $('#charlora-select-all').on('click', () => {
        const list = filteredCharacters();
        for (const character of list) {
            bulkSelection.add(character.avatar);
        }
        renderBulkList();
        setBulkStatus(`${list.length} card(s) selected.`);
    });

    $('#charlora-clear-bulk').on('click', () => {
        bulkSelection.clear();
        renderBulkList();
        setBulkStatus('Selection cleared.');
    });

    $('#charlora-apply-bulk').on('click', async () => {
        // First-segment name resolution runs against the library (the retired
        // extension's format, extended): library name, path or basename all
        // resolve; raw paths pass through; bare unmatched names are reported.
        const resolved = resolveBulkText(loraLibrary(), String($('#charlora-bulk-text').val() || ''), resolveKeywordOf);
        const lines = resolved.entries;
        if (!lines.length) {
            setBulkStatus(resolved.unresolved.length
                ? `Nothing to add — unresolved: ${resolved.unresolved.join(', ')}`
                : 'Nothing to add — paste one LoRA line per LoRA.');
            return;
        }
        const targets = filteredCharacters().filter(character => bulkSelection.has(character.avatar));
        if (!targets.length) {
            setBulkStatus('No cards selected.');
            return;
        }
        let cards = 0;
        let added = 0;
        let skipped = 0;
        let failed = 0;
        for (const character of targets) {
            // The list view may hold cards without their full extension payload
            // (fresh page load), so re-read each card from the server before merging;
            // otherwise replaying the same paste would duplicate every entry.
            let data = characterData(character);
            if (character.avatar) {
                try {
                    const freshResponse = await fetch('/api/characters/get', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ avatar_url: character.avatar }),
                    });
                    if (freshResponse.ok) {
                        const fresh = await freshResponse.json();
                        data = characterData(fresh);
                        syncCardMirror(character, { enabled: data.enabled, entries: data.entries });
                    } else {
                        console.warn('[Character LoRA] card data refresh rejected with HTTP ' + freshResponse.status);
                    }
                } catch (error) {
                    console.warn('[Character LoRA] could not refresh card data from the server', error);
                }
            }
            const merged = mergeBulkEntries(data.entries, lines);
            skipped += merged.skipped;
            if (!merged.added) {
                continue;
            }
            const payload = { enabled: data.enabled !== false, entries: merged.entries };
            if (await applyCardData(character, payload)) {
                cards += 1;
                added += merged.added;
            } else {
                failed += 1;
            }
        }
        let message = `Added ${added} entr${added === 1 ? 'y' : 'ies'} to ${cards} card(s)`;
        if (skipped) {
            message += `, skipped ${skipped} duplicate(s)`;
        }
        if (failed) {
            message += `, ${failed} card(s) failed (console)`;
        }
        if (resolved.unresolved.length) {
            message += `; unresolved: ${resolved.unresolved.join(', ')}`;
        }
        setBulkStatus(message);
        console.log(`[Character LoRA] bulk apply: ${message} — targets ${targets.length}, LoRA(s) ${lines.length}`);
        if (targets.some(target => target.avatar === editedCharacter()?.avatar)) {
            refreshFromCharacter();
        }
        renderBulkList();
    });

    renderBulkList();
}

// ------------------------------ generation hooks ------------------------------

function onPromptProcessing(data) {
    if (!data || typeof data.prompt !== 'string') {
        return;
    }
    const character = imageCharacter();
    // Always-on roots contribute their trigger on every picture, including
    // ones with no character card in sight.
    const entries = [...rootLoraEntries(), ...(character ? activeEntries(character) : [])];
    if (!entries.length) {
        return;
    }

    const keywords = [];
    for (const entry of entries) {
        const keyword = String(entry.keyword || '').trim();
        if (keyword && !keywords.some(existing => existing.toLowerCase() === keyword.toLowerCase())) {
            keywords.push(keyword);
        }
    }
    if (!keywords.length) {
        return;
    }

    const prompt = data.prompt.toLowerCase();
    if (keywords.every(keyword => prompt.includes(keyword.toLowerCase()))) {
        return;
    }

    const prefix = keywords.join(settings().separator || ', ');
    data.prompt = `${prefix}, ${data.prompt}`;
    console.log(`[Character LoRA] prepended trigger: ${prefix}`);
}

/**
 * Every LoRA that belongs in the graph, in stack order: the always-on roots
 * first (a style sits under the character's identity), then the character's own
 * entries, then any extra tier (library selections from the curation round).
 * Duplicates by resolved ComfyUI name are dropped (mergeLoraStack) — stacking
 * the same file twice doubles its effective strength, which is never what a
 * duplicate line means. First occurrence wins.
 * @param {any} character
 * @param {Array<any>} [extra] additional resolved entries (library tier)
 * @returns {Promise<Array<any>>}
 */
async function workflowEntries(character, extra = []) {
    const roots = rootLoraEntries();
    const own = character ? entriesFromData(await freshCharacterData(character)) : [];
    return mergeLoraStack([roots, own, extra]);
}

// ---------------------------------- init ----------------------------------

jQuery(async () => {
    settings();
    buildSettingsBlock();
    buildCharacterBlock();

    $('#advanced_div').on('click', () => setTimeout(refreshFromCharacter, 0));
    $('#character_popup_ok').on('click', () => {
        const character = editedCharacter();
        if (!character || viewAvatar !== character.avatar) {
            // Never write one character's LoRA list onto another card.
            refreshFromCharacter();
            return;
        }
        clearTimeout(saveTimer);
        persistData(currentView());
    });

    eventSource.on(event_types.CHARACTER_EDITOR_OPENED, () => setTimeout(refreshFromCharacter, 0));
    eventSource.on(event_types.CHARACTER_PAGE_LOADED, () => {
        freshCache.clear();
        setTimeout(refreshFromCharacter, 0);
    });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        freshCache.clear();
        setTimeout(refreshFromCharacter, 0);
    });

    eventSource.on(event_types.SD_PROMPT_PROCESSING, onPromptProcessing);

    installBridge();
    console.log('[Character LoRA] loaded');
});

// ---- exports for SillyAtelier's build-time injection (index.js) ----
export {
    applyLoraToWorkflow,
    workflowEntries,
    resolveEntryName,
    rootLoraEntries,
    entriesFromData,
    freshCharacterData,
};
