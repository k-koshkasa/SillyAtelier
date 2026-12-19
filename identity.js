/**
 * Identity-token helpers for persona-locked character LoRAs (CharacterLoRA bridge).
 *
 * A persona LoRA encodes a specific character's identity; its trigger keyword is
 * the token the final image prompt should use for that character — "ohxw_jane is
 * sitting on the porch", not "Jane ...". Asking a chat model to obey that in
 * prose is unreliable (it writes "Jane", "she", "a woman"), so the default path
 * is deterministic: the writer writes normally, and `applyIdentityTokens` swaps
 * every mention of the display name for the token afterwards. Asking the model
 * stays available (see `buildIdentityDirective`), but the rewrite is what makes
 * the token guaranteed.
 *
 * Pure functions; tested in test/identity.test.mjs.
 */

/**
 * Instruction lines appended to the mode brief for the quiet-prompt call.
 *
 * Only used when the panel has "tell the writer the LoRA tokens" switched on.
 * The wording is deliberately narrow: name once with the token, pronouns are
 * fine after that, and the display name never appears. The earlier version
 * forbade pronouns too, which pushed models into repeating the token in every
 * sentence and mangling the prose.
 *
 * @param {{name: string, keyword: string}[]} tokens persona tokens, primary character first
 * @param {boolean} strong when the picture is of the primary character (Character and Face close-up modes):
 *   the primary token gets the hard naming rule; others get the mapping table.
 * @returns {string} directive text ('' when no tokens)
 */
export function buildIdentityDirective(tokens, strong = false) {
    const list = (tokens || []).filter(t => t && String(t.keyword || '').trim());
    if (!list.length) {
        return '';
    }
    const primary = list[0];
    const keyword = String(primary.keyword).trim();
    const lines = [];
    if (strong) {
        lines.push(
            `Identity token: the subject of this picture (${primary.name || 'the character'}) is activated by the LoRA token "${keyword}". `
            + `Name them by writing exactly "${keyword}" — never "${primary.name || 'the display name'}", never "a woman"/"the man", `
            + `and never a description where a name belongs. Pronouns ("she", "her") are fine after the first mention. `
            + `Example: "${keyword} sits on the porch, her sleeves pushed up".`,
        );
    } else {
        const pairs = list.map(t => {
            const k = String(t.keyword).trim();
            return t.name ? `"${k}" = ${t.name}` : `"${k}"`;
        }).join(', ');
        lines.push(
            `Identity tokens: when the picture includes one of these characters, write their name as the token — `
            + `${pairs}. Pronouns after the first mention are fine; display names and "the woman"/"the man" are not.`,
        );
    }
    for (const t of list.slice(1)) {
        const k = String(t.keyword).trim();
        if (k && k.toLowerCase() !== keyword.toLowerCase()) {
            lines.push(`Secondary identity token: ${t.name || 'another character'} must be named "${k}".`);
        }
    }
    return lines.join('\n');
}

/** Characters that can be part of a name or a trigger token. `_` counts: "jane" must not match inside "jane_lock". */
/** @param {string|undefined} ch */
function isNameChar(ch) {
    if (!ch) {
        return false;
    }
    const code = ch.codePointAt(0) || 0;
    return (code >= 48 && code <= 57)             // 0-9
        || (code >= 65 && code <= 90)             // A-Z
        || (code >= 97 && code <= 122)            // a-z
        || ch === '_'
        || code > 127;                            // anything non-ASCII (accents, CJK)
}

/** @param {string} value */
function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The strings that mean "this character" in prose: the whole display name, then
 * each word of it (so "Jane Doe" is also caught when the model writes "Jane").
 * Words shorter than three characters are skipped — "Jo" matches too much.
 * @param {string} name
 * @returns {string[]} longest first, deduped case-insensitively
 */
export function nameVariants(name) {
    const full = String(name || '').trim();
    if (!full) {
        return [];
    }
    const words = full.split(/[\s._-]+/).filter((word) => word.length >= 3);
    const out = [full, ...words];
    const seen = new Set();
    const unique = [];
    for (const variant of out) {
        const key = variant.toLowerCase();
        if (!variant || seen.has(key)) {
            continue;
        }
        seen.add(key);
        unique.push(variant);
    }
    return unique.sort((a, b) => b.length - a.length);
}

/**
 * Levenshtein distance with an early exit above `max`. Only used for tokens long
 * enough that a one-letter slip is more likely a typo than a different word.
 * @param {string} a @param {string} b @param {number} max
 * @returns {number}
 */
function editDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) {
        return max + 1;
    }
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
        const current = [i];
        let best = i;
        for (let j = 1; j <= b.length; j += 1) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
            best = Math.min(best, current[j]);
        }
        if (best > max) {
            return max + 1;
        }
        previous = current;
    }
    return previous[b.length];
}

/**
 * Replace every whole-word mention of `variant` with `keyword`, case-insensitive,
 * and tolerate a one-character typo for variants of six or more characters.
 * Possessives survive ("Jane's" -> "ohxw_jane's") because the apostrophe is not a
 * name character. A keyword that already contains the variant is never rewritten
 * into itself: the `_` in "ohxw_jane" blocks the "jane" boundary.
 * @param {string} text
 * @param {string} variant
 * @param {string} keyword
 * @returns {{text: string, count: number}}
 */
function replaceVariant(text, variant, keyword) {
    const pattern = new RegExp(escapeRegExp(variant), 'giu');
    let count = 0;
    const out = text.replace(pattern, (match, offset) => {
        const before = offset > 0 ? text[offset - 1] : '';
        const after = text[offset + match.length] || '';
        if (isNameChar(before) || isNameChar(after)) {
            return match;
        }
        count += 1;
        return keyword;
    });

    if (variant.length >= 6 && !out.toLowerCase().includes(keyword.toLowerCase())) {
        // Typo tolerance, applied to whole words only.
        const words = out.split(/(\s+)/);
        for (let i = 0; i < words.length; i += 1) {
            const word = words[i];
            const bare = word.replace(/[^\p{L}\p{N}_]+$/u, '');
            if (!bare || bare.length < variant.length - 1 || bare.length > variant.length + 1) {
                continue;
            }
            if (bare.toLowerCase() === variant.toLowerCase()) {
                continue;
            }
            if (bare[0]?.toLowerCase() !== variant[0]?.toLowerCase()) {
                continue;
            }
            if (editDistance(bare.toLowerCase(), variant.toLowerCase(), 1) <= 1) {
                words[i] = keyword + word.slice(bare.length);
                count += 1;
            }
        }
        return { text: words.join(''), count };
    }
    return { text: out, count };
}

/**
 * Swap display names for LoRA tokens in a finished image prompt.
 *
 * This is the LoRA identity step, and it does not involve the chat model: the
 * writer produces ordinary prose, this rewrites the names the LoRA was not
 * trained on into the token it was trained on. Idempotent — a prompt that already
 * says "ohxw_jane" is returned unchanged.
 *
 * @param {string} prompt final image prompt
 * @param {{name: string, keyword: string}[]} tokens
 * @returns {{prompt: string, replaced: number, terms: string[]}} the rewritten
 *   prompt, how many mentions were swapped, and which names were found
 */
export function applyIdentityTokens(prompt, tokens) {
    let text = String(prompt ?? '');
    let replaced = 0;
    /** @type {string[]} */
    const terms = [];
    const seenTokens = new Set();
    for (const token of tokens || []) {
        const keyword = String(token?.keyword || '').trim();
        const name = String(token?.name || '').trim();
        if (!keyword || !name || keyword.toLowerCase() === name.toLowerCase()) {
            continue;
        }
        if (seenTokens.has(keyword.toLowerCase())) {
            continue;
        }
        seenTokens.add(keyword.toLowerCase());
        let touched = 0;
        for (const variant of nameVariants(name)) {
            const result = replaceVariant(text, variant, keyword);
            text = result.text;
            touched += result.count;
        }
        if (touched) {
            replaced += touched;
            terms.push(`${name} -> ${keyword} (x${touched})`);
        }
    }
    return { prompt: text, replaced, terms };
}

/**
 * Mirror of CharacterLoRA's SD_PROMPT_PROCESSING behavior, which only the stock
 * SD extension emits: Krea2Gen calls /api/sd/comfy/generate directly, so
 * trigger keywords are prepended here instead. Keywords already present in the
 * prompt (case-insensitive) are not duplicated — persona tokens usually arrive
 * inline because the model followed the identity directive.
 * @param {string} prompt final image prompt
 * @param {string[]} keywords entry keywords
 * @param {string} separator join string
 * @returns {string} prompt with missing keywords prepended
 */
export function prependMissingKeywords(prompt, keywords, separator = ', ') {
    const text = String(prompt || '');
    const lower = text.toLowerCase();
    /** @type {string[]} */
    const missing = [];
    for (const raw of keywords || []) {
        const keyword = String(raw || '').trim();
        if (!keyword || lower.includes(keyword.toLowerCase())) {
            continue;
        }
        if (missing.some((existing) => existing.toLowerCase() === keyword.toLowerCase())) {
            continue;
        }
        missing.push(keyword);
    }
    if (!missing.length) {
        return text;
    }
    return `${missing.join(separator || ', ')}, ${text}`;
}

/**
 * The name the prompt actually uses for the subject: the LoRA identity token
 * that encodes this character, if the bridge has one, else the display name.
 * `tokens` is the list returned for exactly this character
 * (bridge.personaTokens([character])).
 *
 * Reference directives must name the subject the way the prompt does —
 * passing the character object itself once put the literal "[object Object]"
 * into every directive clause.
 *
 * @param {{name?: any} | null | undefined} character
 * @param {any[]} [tokens] persona tokens for that character
 * @returns {string} the token when one exists, the display name otherwise
 */
export function subjectName(character, tokens) {
    const keyword = String(tokens?.[0]?.keyword ?? '').trim();
    if (keyword) {
        return keyword;
    }
    return String(character?.name ?? '');
}
