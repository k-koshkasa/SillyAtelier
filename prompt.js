/**
 * Prompt construction for the Krea 2 pipeline: the per-mode briefs, the sheets
 * that carry identity/setting, and the request the chat LLM actually receives.
 *
 * DOM-free and free of SillyTavern globals, so the whole mode matrix is
 * unit-testable in plain Node (test/prompt.test.mjs). index.js supplies the raw
 * sources (character card, persona description, scenario, chat history) and the
 * quiet-prompt call; everything about *what the writer model is told* lives here.
 *
 * Priority chain the request encodes, strongest last:
 *   sillyatelier.txt (dialect)  ->  character sheet (identity)  ->  persona / scenario
 *   ->  ## Current moment (older messages)  ->  ## Situation to depict (the
 *   brief, plus the last message under a header chosen per mode).
 *
 * The last-message header is mode-specific on purpose: a single "draw exactly
 * this moment" line made every mode behave like the Last message mode and
 * overrode the brief (and contradicted Background mode's "no people in the
 * frame").
 */

// ============================ PLANNED PROMPT LAYOUT ============================
// One shared system instruction (sillyatelier.txt); the brief changes per mode.
/** @type {Record<number, string>} */
export const MODE_BRIEFS = {
    0: '{{char}}, as established in this conversation: build, face, hair, clothing, and the place they are in.',
    1: '{{user}}, as established in this conversation: appearance, clothing, and the place they are in.',
    2: 'the current scene: {{char}}, {{user}} if present, and the surroundings as established in the conversation.',
    3: 'the events, characters and setting of the last message of this conversation.',
    4: 'the moment described in the last message of this conversation.',
    5: 'a close-up of {{char}}\'s face and head as established in this conversation.',
    7: 'the place around the characters in the last message, with no people in the frame.',
    8: "the scene of the last message seen through {{user}}'s own eyes: first person, standing where {{user}} stands and at their eye height, looking at whatever {{user}} is looking at — the other characters facing them, the place in front of them, and {{user}}'s own hands, arms or body at the edge of the frame. Never {{user}}'s face.",
    11: '{0}',
};

/** @type {Record<number, string>} */
export const MODE_LABELS = {
    0: 'Character',
    1: 'User',
    2: 'Scenario',
    3: 'Raw last message',
    4: 'Last message',
    5: 'Face close-up',
    7: 'Background',
    8: 'POV (last message)',
    11: 'Free mode',
};

/**
 * Full human-readable label for a wand mode, for debug rows, console lines and
 * comments: "POV mode" / "Last message mode" instead of "mode 8" / "mode 4".
 * Numbered modes without a name keep the numeric fallback.
 *
 * @param {number|string|null|undefined} mode
 * @returns {string}
 */
export function modeDisplay(mode) {
    const raw = String(mode ?? '').trim();
    if (/^\d+$/.test(raw)) {
        const label = MODE_LABELS[Number(raw)];
        if (label) {
            return `${label.replace(/\s*\(.*\)\s*$/, '')} mode`;
        }
        return `mode ${raw}`;
    }
    if (!raw) {
        return 'Direct run';
    }
    return raw.charAt(0).toUpperCase() + raw.slice(1);
}

// Orientation rule: the LLM is forced to open its reply with 'portrait' or
// 'landscape'; the request dimensions then flip short/long side accordingly.
export const ORIENTATION_RULE = 'Start the description itself with the single word "portrait" or "landscape" — "portrait" if the picture should be taller than wide, "landscape" if wider than tall — then ", ", then the rest of the description.';
export const ORIENTATION_LEAD_RE = /^\s*(portrait|landscape)\s*[,:\u2014\u2013-]\s*/i;

/**
 * @param {string} text prompt text
 * @returns {{orientation: 'portrait'|'landscape', rest: string}} the orientation
 * word stripped from the text (falls back to a keyword scan, then landscape).
 */
export function pickOrientation(text) {
    const s = String(text || '').trim();
    const lead = ORIENTATION_LEAD_RE.exec(s);
    if (lead) {
        const orientation = /** @type {'portrait' | 'landscape'} */ (lead[1].toLowerCase());
        return { orientation, rest: s.replace(ORIENTATION_LEAD_RE, '').trim() };
    }
    if (/\bportrait\b/i.test(s) && !/\blandscape\b/i.test(s)) {
        return { orientation: 'portrait', rest: s };
    }
    if (/\blandscape\b/i.test(s)) {
        return { orientation: 'landscape', rest: s };
    }
    return { orientation: 'landscape', rest: s };
}

export const BRIEF_MARKER = '## The brief';
export const SITUATION_HEADER = '## Situation to depict';
export const CONTEXT_HEADER = '## Current moment — the real state right now. Where this contradicts the character sheet above, this section wins for location, clothing, pose and any transient state:';
export const CHARACTER_HEADER = '## Character sheet';
export const PERSONA_HEADER = '## Persona sheet';
export const SCENARIO_HEADER = '## Scenario';

/**
 * How the newest chat message is presented, per mode:
 *   draw      - it IS the picture (Raw last message and Last message modes)
 *   place     - it is the source of the location only (Background mode)
 *   evidence  - it tells us how people look and where they are, but the brief
 *               decides the framing (Character, User, Scenario, Face close-up)
 *   firstPerson - it IS the picture, seen through the player's eyes (POV mode)
 *   reference - it is background only; the brief is the request (Free mode)
 * @type {Record<string, string>}
 */
export const LAST_MESSAGE_HEADERS = {
    draw: '### The last message of the conversation, verbatim — draw exactly this moment; everything above is background:',
    place: '### The last message of the conversation, verbatim — draw only the place it happens in, with no people in the frame; everything above is background:',
    evidence: '### The last message of the conversation, verbatim — evidence for how people look and where they are, not the subject. Draw the brief above:',
    firstPerson: '### The last message of the conversation, verbatim — draw this moment as the player sees it: first person, from their eyes, at their eye height. Their own hands, arms or body may cross the frame edges; their face is never in frame:',
    reference: '### For reference only, the last message of the conversation. Draw the brief above; ignore this line unless the brief asks for it:',
};

/**
 * @param {number} mode wand mode key
 * @returns {'draw'|'place'|'firstPerson'|'evidence'|'reference'} how to treat the newest message
 */
export function lastMessagePolicy(mode) {
    switch (Number(mode)) {
        case 3:
        case 4:
            return 'draw';
        case 7:
            return 'place';
        case 8:
            return 'firstPerson';
        case 11:
            return 'reference';
        default:
            return 'evidence';
    }
}

/** @param {number} mode wand mode key */
export function lastMessageHeader(mode) {
    return LAST_MESSAGE_HEADERS[lastMessagePolicy(mode)];
}

/** True when the mode's brief talks about the user, so the persona belongs in the request.
 * @param {number} mode wand mode key
 * @returns {boolean}
 */
export function modeUsesUser(mode) {
    return String(MODE_BRIEFS[Number(mode)] ?? '').includes('{{user}}');
}

/**
 * The sillyatelier system preset mandates a SEGMENT-formatted reply.
 * Extract the segment body; fall back to the whole reply if the model ignored it.
 * @param {string} str raw LLM reply
 * @returns {string} the description, whitespace-collapsed
 */
export function parseSegmentReply(str) {
    if (!str) {
        return '';
    }
    const marker = /={3,}\s*SEGMENT:\s*([^\s=][^\r\n=]*?)\s*={3,}/i;
    const match = marker.exec(str);
    let body = str;
    if (match) {
        const after = str.slice(match.index + match[0].length);
        const next = marker.exec(after);
        body = next ? after.slice(0, next.index) : after;
    }
    body = body.replace(/^[\s`]+|[\s`]+$/g, '');
    return body.replace(/\s+/g, ' ').trim();
}

/** The quiet-prompt text: brief first, then the instruction.
 * @param {string} instruction sillyatelier.txt
 * @param {string} brief mode brief
 * @returns {string}
 */
export function buildQuietPrompt(instruction, brief) {
    return `${BRIEF_MARKER}\n\n${brief}\n\n${String(instruction || '').trim()}`;
}

// ============================ REFERENCES (P2) ============================
// The reply may carry one extra segment before the prompt:
//
//   ===SEGMENT: References===
//   location=old mill, outfit=red coat
//   ===SEGMENT: Enhanced prompt===
//   portrait, ...
//
// The renderer resolves those tags against the chat's board, bakes what is
// missing, and only then writes the scene. Parsing lives here so the contract
// is testable without a browser; resolution lives in refs.js.

export const REFS_HEADER = '===SEGMENT: References===';
export const REF_KINDS = ['location', 'outfit', 'person', 'prop', 'style'];
/** The encoder takes four images; a fifth tag is dropped by the renderer. */
export const REF_LIMIT = 4;

const SEGMENT_ANY_RE = /={3,}\s*SEGMENT:\s*([^\s=][^\r\n=]*?)\s*={3,}/i;

/**
 * Split the optional References segment out of a reply.
 * @param {string} str raw LLM reply
 * @returns {{tags: Array<{kind: string, label: string}>, rest: string}}
 */
export function parseRefsSegment(str) {
    const text = String(str || '');
    const match = /={3,}\s*SEGMENT:\s*References\s*={3,}/i.exec(text);
    if (!match) {
        return { tags: [], rest: text };
    }
    const after = text.slice(match.index + match[0].length);
    const next = SEGMENT_ANY_RE.exec(after);
    const block = next ? after.slice(0, next.index) : after;
    const rest = text.slice(0, match.index) + (next ? after.slice(next.index) : '');
    return { tags: parseRefTags(block), rest };
}

/**
 * `location=old mill, outfit=red coat` (also newlines, semicolons, bare labels).
 * Unknown kinds fall back to `prop` rather than dropping the tag.
 * @param {string} block
 * @returns {Array<{kind: string, label: string}>}
 */
export function parseRefTags(block) {
    const out = [];
    const seen = new Set();
    for (const raw of String(block || '').split(/[,\n;]+/)) {
        const entry = raw.replace(/^[\s`*\-•]+|[\s`*]+$/g, '');
        if (!entry) {
            continue;
        }
        const eq = entry.indexOf('=');
        let kind = eq === -1 ? 'prop' : entry.slice(0, eq).trim().toLowerCase();
        let label = eq === -1 ? entry : entry.slice(eq + 1);
        label = label.replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (!REF_KINDS.includes(kind)) {
            kind = 'prop';
        }
        if (!label) {
            continue;
        }
        const key = `${kind}:${label.toLowerCase()}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        out.push({ kind, label });
    }
    return out;
}

/**
 * The block the writer model gets before it writes the scene: the reference
 * images this chat already has, in a form it can copy labels from, the rules
 * that decide how many and which kinds may be tagged, and the segment syntax.
 *
 * The library is not decoration — it is how the writer chooses relevant
 * references instead of guessing from prose, so the rules are stated as limits
 * the renderer enforces, not as advice:
 *   * at most `limit` tags in total (the encoder takes four images);
 *   * at most ONE location, because a picture is set in one place and the
 *     renderer asks the player to resolve a second one anyway;
 *   * nothing frozen by the player, ever;
 *   * nothing that is not actually in the frame.
 * @param {Array<{kind: string, label: string, aliases?: string[], detail_px?: number, id?: string}>} concepts
 * @param {{limit?: number, pinned?: string[], frozen?: string[]}} [options]
 * @returns {string}
 */
export function buildRefsRule(concepts = [], options = {}) {
    const limit = Number(options.limit) || REF_LIMIT;
    const pinned = new Set(Array.isArray(options.pinned) ? options.pinned : []);
    const frozen = new Set(Array.isArray(options.frozen) ? options.frozen : []);
    const usable = (concepts || []).filter((c) => REF_KINDS.includes(c?.kind) && c?.label);
    /** @param {any} c */
    const describe = (c) => {
        const aliases = (c.aliases || []).filter(Boolean);
        const bits = [`${c.kind} "${c.label}"`];
        if (aliases.length) {
            bits[0] += ` (also "${aliases.join('", "')}")`;
        }
        if (Number(c.detail_px) > 0) {
            bits.push(`detail ${Number(c.detail_px)}`);
        }
        return bits;
    };
    const known = usable
        .filter((c) => !(c.id && frozen.has(c.id)))
        .map((c) => {
            const bits = describe(c);
            if (c.id && pinned.has(c.id)) {
                bits.push('FORCED into the next picture');
            }
            return `- ${bits.join(' · ')}`;
        });
    const unavailable = usable
        .filter((c) => c.id && frozen.has(c.id))
        .map((c) => `- ${describe(c).join(' · ')}`);
    const locations = usable.filter((c) => c.kind === 'location' && !(c.id && frozen.has(c.id))).length;

    return [
        '## Reference library — what this chat already has',
        known.length
            ? 'These reference images exist and the renderer can attach them to this picture:'
            : 'Nothing is prepared for this chat yet. Tag what the picture needs and the renderer will draw it first.',
        ...known,
        ...(unavailable.length
            ? [
                '### Unavailable this turn (frozen by the player — do not tag these, and do not tag a new reference that stands for them):',
                ...unavailable,
            ]
            : []),
        '### Rules for choosing references (hard limits — the renderer discards anything that breaks them)',
        `1. At most ${limit} tags in total. A fifth tag is dropped.`,
        '2. At most ONE location tag. A picture is set in one place; a second location is refused and the player is asked to pick one.',
        locations > 1
            ? `   (This chat has ${locations} locations on the board: choose the single one this moment happens in.)`
            : null,
        '3. Only tag what the picture actually shows. No tag for something that happens later, is off-frame, or is only mentioned.',
        '4. Copy the label exactly as it is written above (case and punctuation). Do not invent a new label for something the board already has.',
        '5. outfit — only a garment worn by a character who is in this picture. person — only a recurring minor character who is actually in this picture (never the main character: their look comes from the character sheet and LoRA); one tag per person. style — at most one, and only if the whole image should carry it. prop — only if the object is in frame.',
        '6. If nothing on the board belongs in this picture, leave the segment out entirely. An empty or padded References segment is worse than none.',
        '',
        'To use one, put this segment immediately BEFORE the prompt segment:',
        REFS_HEADER,
        'location=old mill, outfit=red coat',
        `Kinds: ${REF_KINDS.join(', ')}.`,
        'Anything the picture needs that is NOT in the list can still be tagged the same way — the renderer',
        'draws that reference first, then the picture. One tag for it, not one per kind.',
    ].filter((line) => line !== null).join('\n');
}

// ============================ LORAS (P4) ============================
// The reply may carry one extra segment before the prompt:
//
//   ===SEGMENT: LoRAs===
//   {"loras":[{"name":"Krea2-Beach-Lingerie","effect":6},{"name":"Pose-Beach"}]}
//
// JSON is the primary form. The per-line degradation fallback ("Name=6/10",
// bare "Name") exists so one malformed entry drops alone instead of taking
// the whole segment with it. Validation against the library — unknown names,
// disabled entries, effect clamping — lives in lora-library.js
// (validateLoraSelections), not here: parsing stays a pure text contract.

export const LORAS_HEADER = '===SEGMENT: LoRAs===';

/**
 * Split the optional LoRAs segment out of a reply. JSON primary, per-line
 * fallback, never throws.
 * @param {string} str raw LLM reply
 * @returns {{picks: Array<{name: string, effect?: number}>, rest: string}}
 */
export function parseLorasSegment(str) {
    const text = String(str || '');
    const match = /={3,}\s*SEGMENT:\s*LoRAs\s*={3,}/i.exec(text);
    if (!match) {
        return { picks: [], rest: text };
    }
    const after = text.slice(match.index + match[0].length);
    const next = SEGMENT_ANY_RE.exec(after);
    const block = next ? after.slice(0, next.index) : after;
    const rest = text.slice(0, match.index) + (next ? after.slice(next.index) : '');
    return { picks: parseLoraPicks(block), rest };
}

/**
 * Parse one LoRAs segment body: `{"loras":[...]}` (or a bare array) first;
 * any failure degrades to per-line "Name=6/10" / "Name: 6" / bare "Name".
 * @param {string} block
 * @returns {Array<{name: string, effect?: number}>}
 */
export function parseLoraPicks(block) {
    const body = String(block || '').replace(/```/g, '').trim();
    if (!body) {
        return [];
    }
    // JSON primary.
    try {
        const parsed = JSON.parse(body);
        const arr = Array.isArray(parsed) ? parsed : parsed?.loras;
        if (Array.isArray(arr)) {
            /** @type {Array<{name: string, effect?: number}>} */
            const picks = [];
            for (const item of arr) {
                const name = String(item?.name ?? (typeof item === 'string' ? item : '') ?? '').trim();
                if (!name) {
                    continue;
                }
                const effect = Number(item?.effect);
                picks.push(Number.isFinite(effect) ? { name, effect } : { name });
            }
            if (picks.length) {
                return picks;
            }
        }
    } catch {
        // Not JSON — fall through to the per-line form.
    }
    // Per-line fallback: one bad line drops alone, the rest survive.
    /** @type {Array<{name: string, effect?: number}>} */
    const picks = [];
    for (const raw of body.split(/[,;\n]+/)) {
        const entry = raw.replace(/^[\s`*\-•]+|[\s`*.]+$/g, '');
        if (!entry) {
            continue;
        }
        // JSON fragments from a half-broken body are not names: a line that
        // still opens with {, [ or " belongs to the failed JSON, not to the
        // per-line form.
        if (/^[\[{"']/.test(entry)) {
            continue;
        }
        const rated = /^(.+?)\s*[=:]\s*(\d{1,2}(?:\.\d+)?)\s*(?:\/\s*10)?$/.exec(entry);
        if (rated) {
            const name = rated[1].replace(/^["'“”]+|["'“”]+$/g, '').trim();
            const effect = Number(rated[2]);
            if (name && /[\p{L}\p{N}]/u.test(name)) {
                picks.push(Number.isFinite(effect) ? { name, effect } : { name });
            }
            continue;
        }
        const name = entry.replace(/^["'“”]+|["'“”]+$/g, '').trim();
        if (/[\p{L}\p{N}]/u.test(name)) {
            picks.push({ name });
        }
    }
    return picks;
}

/**
 * The Tier-1 block the writer model ALWAYS sees when the library is not empty:
 * one line per enabled, user-described LoRA — the exact name to copy, the
 * user's own "when to invoke" line, and a [tunable min–max] marker on the
 * entries the model may rate an effect 1–10 for. ~15–20 tokens per entry;
 * full detail (keywords, tags, what) is one SillyAtelierListLoras call away (Tier 2).
 * @param {Array<Record<string, any>>} entries library entries, already filtered to enabled + has-when
 * @returns {string}
 */
export function buildLorasRule(entries = []) {
    const list = (Array.isArray(entries) ? entries : []).filter((entry) => entry && String(entry.when || '').trim());
    if (!list.length) {
        return '';
    }
    const lines = list.map((entry) => {
        const max = Number.isFinite(Number(entry.max)) ? Number(entry.max) : 1;
        const min = Number(entry.min) || 0;
        const marker = entry.tunable === true ? ` [tunable ${min}–${max}]` : '';
        return `- ${String(entry.name).trim()} — ${String(entry.when).trim()}${marker}`;
    });
    return [
        '## LoRA library — effects this install can add to the picture',
        'Each line is a LoRA the renderer can load. After the dash is the USER-written rule for when it belongs in the picture — match the moment against that rule, never against the LoRA name:',
        ...lines,
        '### Rules (hard limits — the renderer discards anything that breaks them)',
        '1. Include a LoRA only when the moment in the picture matches its rule. When in doubt, leave it out.',
        '2. Copy the name exactly as written above. A name that is not in this list is dropped.',
        '3. Lines marked [tunable min–max]: also rate how STRONG the effect should be, 1 (subtle) to 10 (extreme), as "effect". Untunable lines take no effect rating.',
        '4. If no LoRA belongs in this picture, leave the segment out entirely. An empty or padded segment is worse than none.',
        '',
        'To use them, put this segment immediately BEFORE the prompt segment:',
        LORAS_HEADER,
        '{"loras":[{"name":"Exact-Name","effect":6},{"name":"Other-Name"}]}',
        'Degraded form if you must (one per line): Name=6/10 — but JSON is preferred.',
    ].join('\n');
}

/** Which way round a reference of each kind is drawn. @type {Record<string, string>} */
export const BAKE_ORIENTATION = {
    location: 'landscape',
    outfit: 'portrait',
    person: 'portrait',
    prop: 'landscape',
    style: 'landscape',
};

/** @type {Record<string, (label: string) => string>} */
const BAKE_SUBJECT = {
    location: (label) => `an establishing view of ${label}, the whole space, completely empty of people`,
    outfit: (label) => `${label}, a single garment shown alone on a plain neutral surface, no person and no face`,
    person: (label) => `${label}, a single person shown alone in a front-facing head-and-shoulders portrait, `
        + 'neutral relaxed expression, plain neutral background, no other people',
    prop: (label) => `${label}, a single object shown alone on a plain neutral surface`,
    style: (label) => `a texture and palette study in the style of ${label}, no characters`,
};

/**
 * System prompt for the dedicated reference-description pass. The pass runs as
 * its own rebuilt request (no chat history, no character sheet) so the model
 * describes the reference subject instead of continuing the scene.
 */
export const BAKE_SYSTEM_PROMPT = [
    'You write concise prompts for a text-to-image model that will draw reference photographs for visual continuity in a roleplay.',
    'You are given a reference kind, a label and optional user notes. Write ONLY the prompt for one clean reference image:',
    'no story scene, no current events, no other characters or story props, no captions, no text, no watermark, no preamble and no explanation.',
    '',
    'Rules:',
    '- Start with exactly "portrait" or "landscape", then ", ", then the description.',
    '- Use "portrait" for a person or an outfit; use "landscape" for a location, prop or style.',
    '- Write natural-language prose, not tag soup. Do not use negative-prompt syntax.',
    '- Every person is an adult.',
    '- Be specific, visual and vivid: materials, colours, shapes, wear, light and camera framing — not generic filler.',
    '- Do not phrase the prompt as "a picture of X", "make a background of X" or "X reference image"; describe what is actually there.',
    '- Keep the prompt between 45 and 120 words on one line.',
].join('\n');

/** How each reference kind should be drawn, for the LLM description pass. */
/** @type {Record<string, string>} */
export const BAKE_KIND_GUIDE = {
    location: 'An empty establishing view of the place — no people. Describe architecture, layout, materials, floors, walls, windows, furniture, lighting and time/weather as visible facts.',
    outfit: 'One garment shown alone on a plain neutral surface — no person, no face, no mannequin. Describe cut, silhouette, fabric, colour, pattern, trims, fastenings and wear.',
    person: 'One adult recurring minor character shown alone in a front-facing head-and-shoulders portrait, neutral relaxed expression, plain neutral background, no other people. Describe face, hair, build, skin tone, apparent adult age, distinguishing features and simple neutral clothing.',
    prop: 'One object shown alone on a plain neutral surface — no people and no other objects. Describe shape, size, material, colour, surface, wear, markings and details.',
    style: 'A texture and palette study in the named style — no characters and no scene. Describe medium, brushwork, line quality, palette, contrast, texture and finish.',
};

/**
 * The user message for the reference-description pass. Deliberately carries
 * only the subject data (kind, label, user notes) — no chat history — so a
 * stale scene cannot leak into a freshly requested reference.
 * @param {{kind: string, label: string, description?: string}} input
 * @returns {string}
 */
export function buildBakeUserMessage({ kind, label, description = '' }) {
    const k = REF_KINDS.includes(kind) ? kind : 'prop';
    const subject = String(label || '').trim();
    if (!subject) {
        throw new Error('a reference needs a label');
    }
    const notes = String(description || '').trim();
    return [
        `Reference kind: ${k}`,
        `What this kind must show: ${BAKE_KIND_GUIDE[k]}`,
        `Label: ${subject}`,
        `User notes: ${notes || '(none — use the label and kind guidance only; keep it plausible and specific)'}`,
        '',
        'Write the single-line reference prompt now.',
    ].join('\n');
}

/**
 * Full chat-completion messages for the reference-description pass.
 * @param {{kind: string, label: string, description?: string}} input
 * @returns {Array<{role: string, content: string}>}
 */
export function buildBakeRequest(input) {
    return [
        { role: 'system', content: BAKE_SYSTEM_PROMPT },
        { role: 'user', content: buildBakeUserMessage(input) },
    ];
}

/**
 * Fallback quiet-prompt text for the bake pass (the request rebuild replaces
 * the chat array in SillyTavern, but generateQuietPrompt still needs a value).
 * @param {{kind: string, label: string, description?: string}} input
 */
export function buildBakeQuietPrompt(input) {
    return buildBakeUserMessage(input);
}

/**
 * Normalize a raw LLM bake reply into a one-line prompt with the orientation
 * word required by the kind. Returns '' when the reply has no usable body so
 * the caller can fall back to buildLocalBakePrompt.
 * @param {any} raw
 * @param {string} kind
 * @returns {string}
 */
export function normalizeBakePrompt(raw, kind) {
    const k = REF_KINDS.includes(kind) ? kind : 'prop';
    let text = parseSegmentReply(String(raw ?? ''));
    if (!text) {
        return '';
    }
    text = text
        .replace(/^```[a-z0-9_-]*\s*/i, '')
        .replace(/\s*```$/i, '')
        .replace(/^[\s"'“”`]+|[\s"'“”`]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) {
        return '';
    }
    // Some models add a short preamble ("Here is the prompt: landscape, ...").
    // Cut to the first orientation lead when it is not at position 0.
    const lead = /\b(?:portrait|landscape)\s*[,:\u2014\u2013-]\s*/i;
    const at = lead.exec(text);
    if (at && at.index > 0) {
        text = text.slice(at.index);
    }
    let body = pickOrientation(text).rest.trim();
    if (!body) {
        return '';
    }
    if (body.length < 20) {
        return '';
    }
    if (body.length > 1600) {
        body = body.slice(0, 1600).trimEnd();
    }
    const orientation = BAKE_ORIENTATION[k] || 'landscape';
    return `${orientation}, ${body}`;
}

/**
 * Compose a bake prompt locally, with no model in the loop. Used as the
 * fallback when the LLM description pass is disabled, fails or returns nothing.
 *
 * This exists because the writer has the conversation, the card and the scenario
 * in front of it, and will happily describe the bookshop from the last scene when
 * asked for an apartment. A reference image needs a subject, not prose: the user's
 * own words are both sufficient and the only thing that cannot leak.
 *
 * @param {{kind: string, label: string, description?: string}} input
 * @returns {string} a prompt starting with the orientation word
 */
export function buildLocalBakePrompt({ kind, label, description = '' }) {
    const k = REF_KINDS.includes(kind) ? kind : 'prop';
    const subject = String(label || '').trim();
    if (!subject) {
        throw new Error('a reference needs a label');
    }
    const extra = String(description || '').trim();
    const body = BAKE_SUBJECT[k](subject);
    const tail = 'A clean reference photograph: even light, plain background where the kind allows it, '
        + 'no text, no watermark, no other objects, and nothing carried over from any story.';
    return [`${BAKE_ORIENTATION[k]}, ${body}.`, extra ? `${extra}.` : '', tail]
        .filter(Boolean).join(' ');
}

/**
 * @param {{name?: string, description?: string, data?: {description?: string}}|null|undefined} character
 * @param {number} [maxChars]
 * @returns {string} the character sheet block ('' when there is nothing to say)
 */
export function buildCharacterSheet(character, maxChars = 4000) {
    if (!character) {
        return '';
    }
    const name = String(character.name || '').trim();
    const description = String(character.data?.description || character.description || '').trim();
    if (!description) {
        return '';
    }
    const body = description.length > maxChars
        ? `${description.slice(0, maxChars).trimEnd()}…`
        : description;
    return `${CHARACTER_HEADER}${name ? `: ${name}` : ''}\n\n${body}\n\n[end of character sheet — the passage above fixes the subject's identity and default look only. It is not a description of the current scene; for where they disagree, the current-scene section below is authoritative.]`;
}

/**
 * The user's persona. Without this, User mode ("{{user}}, as established ...") had
 * nothing to draw from: the rebuild drops ST's personaDescription prompt.
 * @param {{name?: string, description?: string}|string|null|undefined} persona
 * @param {number} [maxChars]
 * @returns {string}
 */
export function buildPersonaSheet(persona, maxChars = 1500) {
    if (!persona) {
        return '';
    }
    const name = String(typeof persona === 'string' ? '' : (persona.name || '')).trim();
    const description = String(typeof persona === 'string' ? persona : (persona.description || '')).trim();
    if (!description) {
        return '';
    }
    const body = description.length > maxChars
        ? `${description.slice(0, maxChars).trimEnd()}…`
        : description;
    return `${PERSONA_HEADER}${name ? `: ${name}` : ''}\n\n${body}\n\n[end of persona sheet — fixes who the user is and their default look. The current-scene section below wins for location, clothing and pose.]`;
}

/**
 * The card/chat scenario. Mode 2 asks for "the surroundings as established in
 * the conversation"; the rebuild drops ST's scenario prompt, so it is repeated
 * here.
 * @param {string|null|undefined} scenario
 * @param {number} [maxChars]
 * @returns {string}
 */
export function buildScenarioBlock(scenario, maxChars = 1500) {
    const text = String(scenario || '').trim();
    if (!text) {
        return '';
    }
    const body = text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
    return `${SCENARIO_HEADER}\n\n${body}\n\n[end of scenario — the setting the conversation is built on. The current-scene section below wins where they disagree.]`;
}

/**
 * Text of a chat-completion message: plain string or multimodal parts.
 * @param {{content?: string|Array<{type?: string, text?: string}>}} message
 * @returns {string}
 */
export function messageText(message = {}) {
    const content = message.content;
    if (typeof content === 'string') {
        return content;
    }
    if (Array.isArray(content)) {
        return content
            .filter(part => part && (part.type === 'text' || typeof part.text === 'string'))
            .map(part => String(part.text ?? ''))
            .join('\n');
    }
    return '';
}

/** `[Character] Jane: ...` / `[User] You: ...` / `[Narrator] ...`
 * @param {{role?: string, content?: string|Array<{type?: string, text?: string}>, name?: string}} entry
 * @returns {string}
 */
function renderMessage(entry) {
    const role = entry?.role === 'user' ? 'User' : entry?.role === 'system' ? 'Narrator' : 'Character';
    const name = String(entry?.name || '').trim();
    const speaker = role === 'Narrator' || !name ? role : `${role} ${name}`;
    return `[${speaker}] ${messageText(entry).trim()}`;
}

/** Plain rendering for the newest message: "Jane: ..." when the speaker is known.
 * @param {{role?: string, content?: string|Array<{type?: string, text?: string}>, name?: string}} entry
 * @returns {string}
 */
function renderVerbatim(entry) {
    const name = String(entry?.name || '').trim();
    const text = messageText(entry).trim();
    return name && entry?.role !== 'system' ? `${name}: ${text}` : text;
}

/**
 * Character budget for the writer request, derived from SillyTavern's chat
 * completion settings (`openai_max_context` − `openai_max_tokens`). The
 * request includes the system preset, sheets and brief; history must fit in
 * what remains. Fallbacks apply when ST's settings are unreadable.
 */
export const PROMPT_BUDGET_DEFAULTS = {
    charsPerToken: 3,
    newestChars: 8000,
    olderTotalChars: 16000,
    olderEachChars: 4000,
    minInputTokens: 1024,
    fallbackTotalChars: 24000,
};

/**
 * @param {{maxContext?: number|string, maxTokens?: number|string, charsPerToken?: number}} [settings]
 * @returns {{totalChars: number, newestChars: number, olderTotalChars: number, olderEachChars: number, inputTokens: number|null}}
 */
export function promptBudget({ maxContext, maxTokens, charsPerToken = PROMPT_BUDGET_DEFAULTS.charsPerToken } = {}) {
    const base = PROMPT_BUDGET_DEFAULTS;
    const perToken = Number.isFinite(Number(charsPerToken)) && Number(charsPerToken) > 0
        ? Number(charsPerToken)
        : base.charsPerToken;
    const ctx = Number(maxContext);
    if (!Number.isFinite(ctx) || ctx <= 0) {
        return {
            totalChars: base.fallbackTotalChars,
            newestChars: base.newestChars,
            olderTotalChars: base.olderTotalChars,
            olderEachChars: base.olderEachChars,
            inputTokens: null,
        };
    }
    const out = Number(maxTokens);
    const reserved = Number.isFinite(out) && out > 0 ? out : 0;
    const inputTokens = Math.max(base.minInputTokens, Math.floor(ctx - reserved));
    const totalChars = Math.max(2000, Math.floor(inputTokens * perToken));
    const newestChars = Math.min(base.newestChars, Math.max(1000, Math.floor(totalChars / 3)));
    const olderTotalChars = Math.min(base.olderTotalChars, Math.max(0, totalChars - newestChars));
    const olderEachChars = Math.min(base.olderEachChars, Math.max(500, Math.floor(olderTotalChars / 2)));
    return { totalChars, newestChars, olderTotalChars, olderEachChars, inputTokens };
}

/**
 * Keep the head and tail of a long text, marking what was omitted (the newest
 * message's ending is usually the action being drawn).
 * @param {any} value
 * @param {number} limit max characters
 * @returns {string}
 */
export function truncateMiddle(value, limit) {
    const text = String(value ?? '');
    const max = Math.floor(Number(limit) || 0);
    if (max <= 0) {
        return '';
    }
    if (text.length <= max) {
        return text;
    }
    const omitted = text.length - max;
    const marker = `\n[… ${omitted} chars omitted …]\n`;
    if (marker.length >= max) {
        return text.slice(0, max);
    }
    const room = max - marker.length;
    const head = Math.ceil(room * 0.7);
    const tail = room - head;
    return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(-tail) : ''}`;
}

/**
 * Builds the chat-completion request the prompt writer sees.
 *
 * @param {{instruction?: string, brief?: string, mode?: number, history?: Array<{role: string, content: string, name?: string}>, contextCount?: number, sources?: {character?: any, persona?: any, scenario?: string}, extraSystem?: string[], budget?: {totalChars?: number, newestChars?: number, olderTotalChars?: number, olderEachChars?: number}}} [options]
 * @param {string} [options.instruction] sillyatelier.txt (the only system preset)
 * @param {string} [options.brief] the mode brief (+ identity + orientation rule)
 * @param {number} [options.mode] wand mode, decides sheet set and last-message header
 * @param {Array<{role: string, content: string, name?: string}>} [options.history] oldest -> newest
 * @param {number} [options.contextCount] messages to carry, newest included (0 = none)
 * @param {{character?: any, persona?: any, scenario?: string}} [options.sources]
 * @param {string[]} [options.extraSystem] extra system blocks after the preset
 * @param {{totalChars?: number, newestChars?: number, olderTotalChars?: number, olderEachChars?: number}} [options.budget]
 *   character limits (promptBudget() output); bounded history keeps a long
 *   reply from overflowing a local model's context
 * @returns {Array<{role: string, content: string}>}
 */
export function buildImageRequest({
    instruction,
    brief,
    mode = 4,
    history = [],
    contextCount = 6,
    sources = {},
    extraSystem = [],
    budget = {},
} = {}) {
    const limit = Math.max(0, Number(contextCount) || 0);
    const out = [{ role: 'system', content: String(instruction || '').trim() }];

    // Extra system blocks sit immediately after the preset, before any sheet or
    // history: they are the strongest place to put "what this chat already has".
    for (const block of extraSystem) {
        const text = String(block || '').trim();
        if (text) {
            out.push({ role: 'system', content: text });
        }
    }

    const characterSheet = buildCharacterSheet(sources.character);
    if (characterSheet) {
        out.push({ role: 'system', content: characterSheet });
    }
    if (modeUsesUser(mode)) {
        const personaSheet = buildPersonaSheet(sources.persona);
        if (personaSheet) {
            out.push({ role: 'system', content: personaSheet });
        }
    }
    if (Number(mode) === 2) {
        const scenarioBlock = buildScenarioBlock(sources.scenario);
        if (scenarioBlock) {
            out.push({ role: 'system', content: scenarioBlock });
        }
    }

    const fallback = promptBudget({});
    const charBudget = {
        totalChars: Number.isFinite(Number(budget?.totalChars)) && Number(budget.totalChars) > 0 ? Number(budget.totalChars) : fallback.totalChars,
        newestChars: Number.isFinite(Number(budget?.newestChars)) && Number(budget.newestChars) > 0 ? Number(budget.newestChars) : fallback.newestChars,
        olderTotalChars: Number.isFinite(Number(budget?.olderTotalChars)) && Number(budget.olderTotalChars) >= 0 ? Number(budget.olderTotalChars) : fallback.olderTotalChars,
        olderEachChars: Number.isFinite(Number(budget?.olderEachChars)) && Number(budget.olderEachChars) > 0 ? Number(budget.olderEachChars) : fallback.olderEachChars,
    };

    const entries = (Array.isArray(history) ? history : [])
        .filter(entry => entry && (entry.role === 'user' || entry.role === 'assistant' || entry.role === 'system'))
        .filter(entry => messageText(entry).trim());

    const total = limit > 0 ? Math.min(limit, entries.length) : 0;
    const newest = total > 0 ? entries[entries.length - 1] : null;
    const older = total > 1 ? entries.slice(entries.length - total, entries.length - 1) : [];

    const situation = String(brief || '').trim();
    const situationBase = `${SITUATION_HEADER}\n\n${situation}`;
    const header = newest ? `\n\n${lastMessageHeader(mode)}\n\n` : '';
    // Everything that cannot be trimmed (preset, sheets, brief, header).
    const fixedChars = out.reduce((sum, message) => sum + String(message.content || '').length, 0)
        + situationBase.length + header.length;
    const historyRoom = Math.max(0, charBudget.totalChars - fixedChars);

    let newestText = '';
    if (newest) {
        const roomForNewest = Math.min(charBudget.newestChars, historyRoom);
        newestText = truncateMiddle(renderVerbatim(newest), roomForNewest);
    }
    const olderRoom = Math.max(0, Math.min(charBudget.olderTotalChars, historyRoom - newestText.length));

    if (older.length && olderRoom > 0) {
        const kept = [];
        let used = 0;
        for (let i = older.length - 1; i >= 0; i -= 1) {
            const separator = kept.length ? 2 : 0; // "\n\n"
            const allowance = Math.min(charBudget.olderEachChars, olderRoom - used - separator);
            if (allowance < 80) {
                break;
            }
            const line = truncateMiddle(renderMessage(older[i]), allowance);
            if (!line) {
                continue;
            }
            used += separator + line.length;
            kept.push(line);
        }
        if (kept.length) {
            kept.reverse();
            out.push({ role: 'system', content: `${CONTEXT_HEADER}\n\n${kept.join('\n\n')}` });
        }
    }

    let situationBlock = situationBase;
    if (newest && newestText) {
        situationBlock += `${header}${newestText}`;
    }
    out.push({ role: 'user', content: situationBlock });
    return out;
}
