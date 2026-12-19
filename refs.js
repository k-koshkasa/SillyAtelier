/**
 * Reference board — per-chat concept store.
 *
 * DOM-free and fetch-injectable so it can be unit-tested with `node --test`
 * and used from the extension without pulling in SillyTavern globals.
 *
 * Store shape (chat_metadata.sillyatelier_refs; the legacy krea2_refs key is
 * still read, and writeBoard drops it):
 *   {
 *     version: 2,
 *     concepts: [{
 *       id, kind, label, aliases[], image, origin, prompt, seed, size[],
 *       createdAt, detail_px, wearer, uses, lastUsed
 *     }],
 *     pending: [{ label, kind, startedAt }],
 *     pinned: [id],   // FORCE: goes into the next picture no matter what
 *     frozen: [id]    // the reverse of FORCE: never picked, automatically
 *   }
 *
 * `pinned` and `frozen` are mutually exclusive per concept: forcing what you
 * froze (or freezing what you forced) clears the other flag, so one list cannot
 * contradict the other.
 *
 * Nothing here assumes a model, a workflow or a size. Kinds are the only
 * vocabulary. 'person' is for recurring minor characters whose face and build
 * must stay consistent; the main character's identity stays on the character
 * sheet + LoRA path, not on a reference image. 'character' itself remains
 * deliberately absent so the writer never tags the protagonist as a board ref.
 */

import { REF_ENCODER_CANDIDATES, profileFromObjectInfo } from './graph.js';

export const STORE_KEY = 'sillyatelier_refs';
/** Pre-release metadata key; readBoard reads it and writeBoard removes it. */
export const LEGACY_STORE_KEY = 'krea2_refs';
export const STORE_VERSION = 2;
export const KINDS = ['location', 'outfit', 'person', 'prop', 'style'];
export const REF_DIR = 'SillyAtelier-refs';
/** Pre-release reference folder; still accepted by sharedRefName(). */
export const LEGACY_REF_DIR = 'krea2refs';

/**
 * Hard cap: more than four reference images is not a prompt, it is a collage.
 * An encoder node may accept fewer — wireRefs checks the chosen profile.
 */
export const MAX_REFS = 4;

/**
 * Kinds where two references cannot describe the same picture. A scene happens
 * in one place, so a second location reference does not add detail — it makes
 * the model average two rooms. Those are resolved by asking the player, never
 * by silently wiring both.
 */
export const EXCLUSIVE_KINDS = ['location'];

/** @param {string} value */
export function slugify(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .slice(0, 48) || 'concept';
}

/**
 * Per-chat folder-safe key. Chat ids can contain anything; uploads are
 * sanitized by ST and ComfyUI, so keep this to [A-Za-z0-9_-].
 * @param {string} chatId
 */
export function chatKey(chatId) {
    const key = String(chatId ?? '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
    return key || 'chat';
}

/**
 * The only path prefix a concept's image may live under when the extension
 * fetches it. ST serves user/images at that root-relative URL, so a concept
 * pointing anywhere else (hand-edited or imported chat_metadata, an external
 * http(s)/data URL) is never fetched by uploadConcept (JS-URL-002 guard).
 */
export const USER_IMAGES_PREFIX = '/user/images/';

/**
 * @param {string} value
 * @returns {boolean} true when the value is a same-origin /user/images/ path without traversal
 */
export function isUserImagesPath(value) {
    const v = String(value ?? '').trim();
    if (!v.startsWith(USER_IMAGES_PREFIX)) {
        return false;
    }
    const rest = v.slice(USER_IMAGES_PREFIX.length);
    return rest.length > 0 && !rest.split('/').some((seg) => seg === '..');
}

/** @param {string} key @param {string} kind @param {string} label @param {string} ext */
export function refFileName(key, kind, label, ext = 'png') {
    const safeExt = String(ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
    return `${chatKey(key)}__${KINDS.includes(kind) ? kind : 'prop'}__${slugify(label)}.${safeExt}`;
}

/** @returns {{version:number, concepts:Array<any>, pending:Array<any>, pinned:string[], frozen:string[]}} */
export function emptyBoard() {
    return { version: STORE_VERSION, concepts: [], pending: [], pinned: [], frozen: [] };
}

/** @param {any} value @returns {string[]} */
function idList(value) {
    return Array.isArray(value) ? value.filter((/** @type {any} */ id) => typeof id === 'string') : [];
}

/**
 * Read the board out of a chat_metadata object without mutating it. Unknown
 * shapes are discarded rather than repaired with invented content.
 * @param {any} root chat_metadata
 */
export function readBoard(root) {
    const raw = root?.[STORE_KEY] ?? root?.[LEGACY_STORE_KEY];
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.concepts)) {
        return emptyBoard();
    }
    return {
        version: Number(raw.version) || STORE_VERSION,
        pending: Array.isArray(raw.pending) ? raw.pending : [],
        pinned: idList(raw.pinned),
        frozen: idList(raw.frozen),
        concepts: raw.concepts.filter((/** @type {any} */ c) => c && c.id && c.image && KINDS.includes(c.kind)),
    };
}

/** @param {any} root chat_metadata @param {ReturnType<typeof emptyBoard>} board */
export function writeBoard(root, board) {
    if (!root || typeof root !== 'object') {
        throw new Error('chat_metadata is not available');
    }
    root[STORE_KEY] = board;
    if (LEGACY_STORE_KEY in root) {
        delete root[LEGACY_STORE_KEY];
    }
    return board;
}

/**
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {{kind:string,label:string,image:string,origin?:string,prompt?:string,
 *          seed?:number|null,size?:number[]|null,detail_px?:number,wearer?:string|null,
 *          aliases?:string[],id?:string}} concept
 */
export function addConcept(board, concept) {
    const kind = String(concept.kind || '');
    if (!KINDS.includes(kind)) {
        throw new Error(`unknown concept kind "${kind}" (expected ${KINDS.join(', ')})`);
    }
    const label = String(concept.label || '').trim();
    if (!label) {
        throw new Error('a concept needs a label');
    }
    const image = String(concept.image || '').trim();
    if (!image) {
        throw new Error('a concept needs an image path');
    }
    const exists = board.concepts.find(
        (c) => c.kind === kind && c.label.toLowerCase() === label.toLowerCase(),
    );
    if (exists) {
        return exists;
    }
    const item = {
        id: concept.id || `c_${Math.random().toString(36).slice(2, 10)}`,
        kind,
        label,
        aliases: Array.isArray(concept.aliases) ? concept.aliases.map(String) : [],
        image,
        origin: concept.origin || 'baked',
        prompt: concept.prompt || '',
        seed: Number.isFinite(concept.seed) ? concept.seed : null,
        size: Array.isArray(concept.size) ? concept.size.slice(0, 2) : null,
        detail_px: Number(concept.detail_px) || null,
        wearer: concept.wearer ?? null,
        createdAt: Date.now(),
        uses: 0,
        lastUsed: null,
    };
    board.concepts.push(item);
    return item;
}

/**
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} id
 */
export function removeConcept(board, id) {
    const before = board.concepts.length;
    board.concepts = board.concepts.filter((c) => c.id !== id);
    board.pinned = (board.pinned || []).filter((pinnedId) => pinnedId !== id);
    board.frozen = (board.frozen || []).filter((frozenId) => frozenId !== id);
    return board.concepts.length !== before;
}

/**
 * Force a concept into the next generation (or release it). The pin survives
 * until a generation consumes it, so it can be set up before pressing draw.
 * Forcing clears a freeze: the user just asked for it by hand.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} id
 * @param {boolean} [pinned]
 * @returns {boolean} whether the concept is pinned afterwards
 */
export function setPinned(board, id, pinned = true) {
    if (!board.concepts.some((c) => c.id === id)) {
        throw new Error('cannot pin a concept that is not on the board');
    }
    board.pinned = Array.isArray(board.pinned) ? board.pinned : [];
    board.frozen = Array.isArray(board.frozen) ? board.frozen : [];
    const has = board.pinned.includes(id);
    if (pinned && !has) {
        board.pinned.push(id);
        board.frozen = board.frozen.filter((frozenId) => frozenId !== id);
    }
    else if (!pinned && has) {
        board.pinned = board.pinned.filter((pinnedId) => pinnedId !== id);
    }
    return board.pinned.includes(id);
}

/**
 * Freeze a concept: the reverse of FORCE. A frozen concept is never selected —
 * not from a writer tag, not from the turn's words, not from a fallback scan —
 * so a board can hold two versions of a place (winter/summer, ruined/restored)
 * and only the one you unfroze is drawn. Freezing releases a pin; the two flags
 * cannot both be set.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} id
 * @param {boolean} [frozen]
 * @returns {boolean} whether the concept is frozen afterwards
 */
export function setFrozen(board, id, frozen = true) {
    if (!board.concepts.some((c) => c.id === id)) {
        throw new Error('cannot freeze a concept that is not on the board');
    }
    board.frozen = Array.isArray(board.frozen) ? board.frozen : [];
    board.pinned = Array.isArray(board.pinned) ? board.pinned : [];
    const has = board.frozen.includes(id);
    if (frozen && !has) {
        board.frozen.push(id);
        board.pinned = board.pinned.filter((pinnedId) => pinnedId !== id);
    }
    else if (!frozen && has) {
        board.frozen = board.frozen.filter((frozenId) => frozenId !== id);
    }
    return board.frozen.includes(id);
}

/** @param {ReturnType<typeof emptyBoard>} board @param {string} id */
export function isFrozen(board, id) {
    return (board.frozen || []).includes(id);
}

/**
 * Frozen concepts, in board order. Used by the writer-facing library block (as
 * "do not tag these") and by the selection log.
 * @param {ReturnType<typeof emptyBoard>} board
 * @returns {Array<any>}
 */
export function frozenConcepts(board) {
    const ids = new Set(board.frozen || []);
    return board.concepts.filter((c) => ids.has(c.id));
}

/**
 * The gate that stopped each concept during selection, in board order.
 * "0 references wired" is otherwise silent: the debug panel holds the reason
 * but dies with the page, and a fully frozen board looks exactly like a broken
 * backend (the upload hop is never even attempted). A pinned concept is never
 * reported frozen — a pin overrides the freeze flag.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string[]} [chosenIds] ids that were actually selected for wiring
 * @returns {Array<{label: string, kind: string, gate: string}>}
 */
export function selectionGates(board, chosenIds = []) {
    const chosen = new Set(chosenIds);
    const pinned = new Set(board.pinned || []);
    const frozen = new Set(board.frozen || []);
    return (board.concepts || []).map((concept) => {
        if (chosen.has(concept.id)) {
            return { label: concept.label, kind: concept.kind, gate: 'wired' };
        }
        if (frozen.has(concept.id) && !pinned.has(concept.id)) {
            return { label: concept.label, kind: concept.kind, gate: 'frozen — never picked' };
        }
        if (!concept.detail_px) {
            return { label: concept.label, kind: concept.kind, gate: 'no detail_px' };
        }
        return { label: concept.label, kind: concept.kind, gate: 'label not in the turn, the prompt or the tags' };
    });
}

/**
 * Same kind + same label, case-insensitive. Used to replace a concept when the
 * user re-draws it with a better description.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} kind
 * @param {string} label
 * @returns {any|null}
 */
export function findSame(board, kind, label) {
    const needle = String(label || '').trim().toLowerCase();
    if (!needle) {
        return null;
    }
    return board.concepts.find(
        (c) => c.kind === kind && c.label.toLowerCase() === needle,
    ) || null;
}

/**
 * Pinned concepts in pin order, skipping ids that no longer exist.
 * @param {ReturnType<typeof emptyBoard>} board
 * @returns {Array<any>}
 */
export function pinnedConcepts(board) {
    return (board.pinned || [])
        .map((id) => board.concepts.find((c) => c.id === id))
        .filter(Boolean);
}

/**
 * Set a concept's vision budget. Validated here so the board cannot hold a value
 * the encoder would silently clamp away.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} id
 * @param {number} detailPx
 * @returns {any} the updated concept
 */
export function setDetail(board, id, detailPx) {
    const px = Math.round(Number(detailPx));
    if (!Number.isFinite(px) || px < 256 || px > 2048) {
        throw new Error('detail must be between 256 and 2048 px');
    }
    const concept = board.concepts.find((c) => c.id === id);
    if (!concept) {
        throw new Error('concept not found');
    }
    concept.detail_px = px;
    return concept;
}

/**
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} label
 */
export function findConcept(board, label) {
    const needle = String(label || '').trim().toLowerCase();
    if (!needle) {
        return null;
    }
    const byLabel = board.concepts.find(
        (c) => c.label.toLowerCase() === needle
            || (c.aliases || []).some((/** @type {any} */ a) => String(a).toLowerCase() === needle),
    );
    if (byLabel) {
        return byLabel;
    }
    // last resort: the label appears inside a longer name ("old mill at dusk")
    return board.concepts.find((c) => needle.includes(c.label.toLowerCase())) || null;
}

/** @param {string} ch */
function isWordChar(ch) {
    if (!ch) {
        return false;
    }
    const code = ch.codePointAt(0) || 0;
    return (code >= 48 && code <= 57)
        || (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || code > 127;
}

/**
 * @param {string} source lowercased haystack
 * @param {string} name lowercased label or alias
 * @returns {boolean} true when name appears as a whole word (plural allowed)
 */
function containsWholeWord(source, name) {
    if (!name) {
        return false;
    }
    let from = 0;
    while (from <= source.length) {
        const at = source.indexOf(name, from);
        if (at === -1) {
            return false;
        }
        const before = at > 0 ? source[at - 1] : '';
        const rest = source.slice(at + name.length);
        const plural = rest.startsWith('es') ? 2 : (rest.startsWith('s') ? 1 : 0);
        const after = rest.slice(plural, plural + 1);
        if (!isWordChar(before) && !isWordChar(after)) {
            return true;
        }
        from = at + 1;
    }
    return false;
}

/**
 * Concepts whose label (or alias) appears as a whole word in the text.
 *
 * This is the deterministic half of selection: it reads what the turn actually
 * says, so a prop the user picked up is wired even when the scene writer never
 * named it in its prompt. Boundaries stop "mill" from matching "millstone" and
 * allow a plural or possessive ("ankhs", "ankh's").
 *
 * Frozen concepts are never returned: the freeze is the user saying "not this
 * one, ever", and a name match is exactly the automatic pick it is meant to stop.
 *
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {string} text
 * @param {number} [limit]
 * @returns {Array<any>}
 */
export function matchConcepts(board, text, limit = MAX_REFS) {
    const source = String(text || '').toLowerCase();
    if (!source) {
        return [];
    }
    const frozen = new Set(board.frozen || []);
    /** @type {Array<any>} */
    const out = [];
    for (const concept of board.concepts) {
        if (frozen.has(concept.id)) {
            continue;
        }
        const names = [concept.label, ...(concept.aliases || [])]
            .map((name) => String(name || '').trim().toLowerCase())
            .filter(Boolean);
        if (names.some((name) => containsWholeWord(source, name))) {
            out.push(concept);
        }
        if (out.length >= limit) {
            break;
        }
    }
    return out;
}

/**
 * Resolve `kind=label` tags against the board.
 *
 * Three outcomes per tag: a usable concept (`refs`), a label the board does not
 * have (`missing`, so it can be baked), and a label the board has but the user
 * froze (`blocked`). Blocked is deliberately separate from missing — a frozen
 * concept must never be re-baked under the same name, which is what treating it
 * as "missing" would do.
 * @param {ReturnType<typeof emptyBoard>} board
 * @param {Array<{kind:string,label:string}>} tags
 * @returns {{refs:Array<any>, missing:Array<{kind:string,label:string}>, blocked:Array<{kind:string,label:string,id:string}>}}
 */
export function resolveTags(board, tags) {
    const refs = [];
    const missing = [];
    const blocked = [];
    for (const tag of tags || []) {
        const kind = String(tag?.kind || '').trim().toLowerCase();
        const label = String(tag?.label || '').trim();
        if (!label) {
            continue;
        }
        const found = findConcept(board, label);
        if (!found) {
            missing.push({ kind: KINDS.includes(kind) ? kind : 'prop', label });
            continue;
        }
        if (isFrozen(board, found.id)) {
            blocked.push({ kind: found.kind, label: found.label, id: found.id });
            continue;
        }
        refs.push(found);
    }
    return { refs, missing, blocked };
}

/**
 * Kinds with more than one candidate in the current selection. A picture has one
 * place, so two location references cannot both be directives; the caller asks
 * the player which one wins instead of wiring a collage.
 * @param {Array<{concept?: any, kind?: string, reason?: string, pinned?: boolean}>} items
 * @returns {Array<{kind: string, items: Array<any>}>}
 */
export function findKindConflicts(items) {
    /** @type {Map<string, Array<any>>} */
    const groups = new Map();
    for (const item of items || []) {
        const kind = String(item?.concept?.kind ?? item?.kind ?? '');
        if (!EXCLUSIVE_KINDS.includes(kind)) {
            continue;
        }
        const list = groups.get(kind) || [];
        list.push(item);
        groups.set(kind, list);
    }
    return [...groups.entries()]
        .filter(([, list]) => list.length > 1)
        .map(([kind, list]) => ({ kind, items: list }));
}

/**
 * Prose clause appended to the scene prompt. The extension owns the numbering
 * so it can never drift from the order the images are wired in.
 *
 * These are written as constraints, not suggestions: the reference image is
 * already attached to the request, and a diffusion prompt that merely "mentions"
 * it comes back as an average of the reference and the prose. Each clause names
 * the Picture, says what it fixes, and says what must not happen instead.
 * @param {Array<{kind:string,label:string,wearer?:string|null}>} refs
 * @param {{charName?:string,startIndex?:number}} [ctx]
 */
export function refClauses(refs, ctx = {}) {
    const who = ctx.charName || 'the character';
    const offset = Math.max(0, Math.trunc(Number(ctx.startIndex) || 0));
    return refs.map((ref, i) => {
        const n = i + 1 + offset;
        switch (ref.kind) {
            case 'location':
                return `Picture ${n} is this same place: the scene happens in it and nowhere else — `
                    + 'architecture, layout, windows, materials, furniture and light are reproduced exactly as shown; '
                    + 'nothing about the place is substituted, extended, merged with another room or re-imagined.';
            case 'outfit':
                return `${ref.wearer || who} wears the garment in Picture ${n}: the same garment, same colour, same fabric, `
                    + 'same cut and trims, worn the same way — it is not redesigned, recoloured, shortened or replaced.';
            case 'person':
                return `The person in Picture ${n} is this same individual: same face, hair, build, skin tone, apparent age `
                    + 'and distinguishing features; they are drawn as that person, not a lookalike or a different stranger — '
                    + 'while their pose, expression, clothing and lighting follow the current scene.';
            case 'style':
                return `Picture ${n} fixes the rendering: its palette, texture and finish apply to the whole image, `
                    + 'and no other rendering style is mixed in.';
            default:
                return `The object in Picture ${n} is the exact same object: same shape, same material, same colour, same wear — `
                    + 'it is present in the frame, not a lookalike and not a substitute.';
        }
    });
}

/**
 * The full directive block for the ComfyUI prompt: one header that says these
 * are hard constraints, then one numbered clause per attached image. Empty when
 * nothing is attached, so a text-only picture never grows reference language.
 * @param {Array<{kind:string,label:string,wearer?:string|null}>} refs
 * @param {{charName?:string,startIndex?:number}} [ctx]
 * @returns {string}
 */
export function referenceDirectives(refs, ctx = {}) {
    const clauses = refClauses(refs, ctx);
    if (!clauses.length) {
        return '';
    }
    return `Reference directives — each one is a mandatory constraint on the attached image, not a suggestion: ${clauses.join(' ')}`;
}

/**
 * Upload a saved reference into ComfyUI's input folder.
 * @param {{comfyUrl:string, fileBase64:string, fileName:string, mime?:string,
 *          fetchImpl?:typeof fetch}} options
 * @returns {Promise<string>} what LoadImage expects ("subfolder/name")
 */
export async function uploadReference({ comfyUrl, fileBase64, fileName, mime = 'image/png', fetchImpl }) {
    const doFetch = fetchImpl || globalThis.fetch;
    const base = String(comfyUrl || '').replace(/\/+$/, '');
    if (!base) {
        throw new Error('ComfyUI URL is not set');
    }
    const bytes = Uint8Array.from(atob(fileBase64), (ch) => ch.charCodeAt(0));
    const form = new FormData();
    form.append('image', new Blob([bytes], { type: mime }), fileName);
    form.append('subfolder', REF_DIR);
    form.append('overwrite', 'true');
    form.append('type', 'input');

    const response = await doFetch(`${base}/upload/image`, { method: 'POST', body: form });
    if (!response.ok) {
        const hint = response.status === 403 || response.status === 405
            ? ' — ComfyUI refuses browser uploads without --enable-cors-header'
            : '';
        throw new Error(`ComfyUI rejected the reference upload (${response.status}) at ${base}${hint}`);
    }
    const body = await response.json();
    if (!body?.name) {
        throw new Error('ComfyUI did not return a filename for the reference');
    }
    return body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
}

/**
 * The LoadImage name for a concept whose file already sits in SillyTavern's
 * user images tree — the shared-folder path. When ComfyUI's `input/SillyAtelier-refs`
 * is a junction to `user/images/SillyAtelier-refs` (the documented setup), a
 * baked reference needs no upload at all: the file is in ComfyUI's input tree
 * the moment the bake saves it, and the graph can load it directly. The
 * pre-release `krea2refs` folder is accepted as an alias so references written
 * before the rename keep resolving.
 *
 * This is also the path that survives what kills the browser hop: an https
 * page fetching a plain-http ComfyUI (mixed content) and a phone, where
 * 127.0.0.1 is the phone, not the server.
 *
 * "/user/images/SillyAtelier-refs/x.png" -> "SillyAtelier-refs/x.png". A full page URL or a
 * path without the leading slash is accepted; anything outside user/images
 * (or an empty rest) is null — there nothing is shared with ComfyUI.
 * @param {?string} imagePath concept.image as stored on the board
 * @returns {string|null}
 */
export function sharedRefName(imagePath) {
    const raw = String(imagePath ?? '').trim();
    const marker = 'user/images/';
    const at = raw.indexOf(marker);
    if (at === -1) {
        return null;
    }
    const rest = raw.slice(at + marker.length).split(/[?#]/)[0];
    // Only the shared reference folder is visible to ComfyUI as an input; a
    // generated picture or another user-images folder is not a valid LoadImage
    // name and would fail there instead of falling back to the hop error.
    const inDir = rest.startsWith(`${REF_DIR}/`) || rest.startsWith(`${LEGACY_REF_DIR}/`);
    return inDir ? rest : null;
}

/** Successful reference-path probes, keyed by URL + candidate list. */
const comfyProbedAt = new Map();
/** The encoder profile chosen by the last successful probe, per cache key. */
const comfyProfiles = new Map();

/**
 * The reference-encoder profile chosen for this ComfyUI URL (any candidate
 * list), or null before a successful probe.
 * @param {string} comfyUrl
 */
export function cachedRefProfile(comfyUrl) {
    const base = String(comfyUrl || '').replace(/\/+$/, '');
    for (const [key, profile] of comfyProfiles) {
        if (key.startsWith(`${base}|`)) {
            return profile;
        }
    }
    return null;
}

/** Drop every cached probe (tests, or after installing a node pack). */
export function forgetRefProbes() {
    comfyProbedAt.clear();
    comfyProfiles.clear();
}

/**
 * The reference path is the one place the browser talks to ComfyUI itself:
 * `POST /upload/image` comes from this page, and the graph then names a
 * LoadImage file plus a reference-encoder node. When that page-to-ComfyUI hop
 * is blocked (CORS off, a different host, a proxy) or no encoder node is
 * installed, the generation fails *after* the writer round with a bare
 * "Failed to fetch" and no clue. Probe both facts first, once per minute, and
 * throw a message that names the actual fix.
 *
 * The encoder is NOT tied to one model: candidates are tried in preference
 * order and the first one whose /object_info declares IMAGE inputs wins; its
 * wiring profile is read from that payload. `classes` overrides the candidate
 * list (the user's Reference encoder class setting).
 *
 * `probeComfyForRefs` is deliberately separate from `uploadReference`: the
 * uploader stays a single POST that tests can drive with a fake fetch.
 * @param {string} comfyUrl
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, cacheMs?: number, now?: () => number, classes?: string[]}} [options]
 * @returns {Promise<{nodeClass:string, imageInputs:string[], detailInputs:string[], needsVae:boolean, needsClip:boolean, hasPrompt:boolean}>} the chosen encoder profile
 */
export async function probeComfyForRefs(comfyUrl, { fetchImpl, timeoutMs = 6000, cacheMs = 60000, now = () => Date.now(), classes } = {}) {
    const base = String(comfyUrl || '').replace(/\/+$/, '');
    if (!base) {
        throw new Error('ComfyUI URL is not set');
    }
    const wanted = (Array.isArray(classes) && classes.length ? classes : REF_ENCODER_CANDIDATES)
        .map((name) => String(name || '').trim())
        .filter(Boolean);
    const key = `${base}|${wanted.join(',')}`;
    const probedAt = comfyProbedAt.get(key);
    if (cacheMs > 0 && probedAt !== undefined && now() - probedAt < cacheMs) {
        return comfyProfiles.get(key);
    }
    const doFetch = fetchImpl || globalThis.fetch;
    const hint = ' (the browser-to-ComfyUI hop failed: an https page cannot fetch a plain-http ComfyUI, and 127.0.0.1 on a phone is the phone — --enable-cors-header fixes neither; SillyAtelier falls back to the shared reference folder when the file is in user/images)';
    const get = async (/** @type {string} */ path) => {
        try {
            return await doFetch(`${base}${path}`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`this page cannot reach ComfyUI at ${base}${path} (${message})${hint}`);
        }
    };
    const stats = await get('/system_stats');
    if (!stats.ok) {
        throw new Error(stats.status
            ? `ComfyUI answered ${stats.status} for ${base}/system_stats${hint}`
            : `could not reach ComfyUI at ${base}/system_stats${hint}`);
    }
    for (const className of wanted) {
        const reply = await get(`/object_info/${encodeURIComponent(className)}`);
        if (!reply.ok) {
            continue;
        }
        const info = await reply.json().catch(() => null);
        const profile = profileFromObjectInfo(info, className);
        if (profile) {
            comfyProbedAt.set(key, now());
            comfyProfiles.set(key, profile);
            return profile;
        }
    }
    throw new Error(`this ComfyUI has no usable reference encoder node (tried ${wanted.join(', ')}). `
        + 'Install a node pack that provides one — any node taking a clip, a prompt and IMAGE inputs works — '
        + 'or set the Reference encoder class in SillyAtelier Settings → ComfyUI.');
}
