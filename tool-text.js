/**
 * Text-form tool calls.
 *
 * Some models do not use the function-calling channel and instead paste the
 * call JSON into the reply, e.g.
 *
 *   [{"name": "SillyAtelierGenerateImage", "arguments": {"prompt": "…", "mode": 2}}]
 *
 * The pre-release name `Krea2GenerateImage` is accepted too: callers may pass
 * an array of tool names so chat text written before the rename still gets
 * picked up.
 *
 * SillyTavern only dispatches real `tool_calls` entries, so that text is inert.
 * This module finds those calls so the extension can honour them, and can strip
 * the JSON back out of the message.
 *
 * DOM-free and unit-tested against the exact shape seen in the chats.
 */

/** @param {string} value */
function escapeRe(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every balanced {...} span in the source, string-aware (braces inside JSON
 * strings do not count).
 * @param {string} src
 * @returns {Array<[number, number]>}
 */
function objectSpans(src) {
    /** @type {Array<[number, number]>} */
    const spans = [];
    /** @type {number[]} */
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let i = 0; i < src.length; i += 1) {
        const ch = src[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (ch === '\\') {
                escaped = true;
            }
            else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        }
        else if (ch === '{') {
            stack.push(i);
        }
        else if (ch === '}') {
            const start = stack.pop();
            if (start !== undefined) {
                spans.push([start, i + 1]);
            }
        }
    }
    return spans;
}

/** @param {string} text */
function tryParse(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}

/**
 * @param {any} value
 * @returns {{prompt: string, mode: number|null}|null}
 */
function normalizeArguments(value) {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const args = value.arguments && typeof value.arguments === 'object' ? value.arguments : value;
    const prompt = String(args.prompt ?? args.subject ?? args.name ?? '').trim();
    if (!prompt) {
        return null;
    }
    const mode = Number(args.mode);
    return { prompt, mode: Number.isFinite(mode) ? mode : null };
}

/** @param {string|string[]} toolName */
function toolNameList(toolName) {
    const list = Array.isArray(toolName) ? toolName : [toolName];
    return list.map((name) => String(name ?? '')).filter(Boolean);
}

/**
 * Find every call to `toolName` (a name, or an array of accepted names —
 * primary plus legacy aliases) embedded in the text.
 * @param {string} text
 * @param {string|string[]} toolName
 * @returns {Array<{prompt: string, mode: number|null, span: [number, number]}>}
 */
export function extractTextToolCalls(text, toolName) {
    const source = String(text || '');
    const names = toolNameList(toolName);
    if (!source || !names.length) {
        return [];
    }
    const spans = objectSpans(source);
    /** @type {Array<{prompt: string, mode: number|null, span: [number, number]}>} */
    const found = [];
    for (const name of names) {
        const nameRe = new RegExp(`"name"\\s*:\\s*"${escapeRe(name)}"`, 'g');
        let match;
        while ((match = nameRe.exec(source)) !== null) {
            const at = match.index;
            // smallest enclosing object
            const owners = spans
                .filter(([start, end]) => start < at && at < end)
                .sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]));
            for (const span of owners) {
                const parsed = tryParse(source.slice(span[0], span[1]));
                const args = parsed ? normalizeArguments(parsed) : null;
                if (args) {
                    found.push({ ...args, span });
                    break;
                }
            }
        }

        // Pseudo-call form: ToolName({...})
        const callRe = new RegExp(`${escapeRe(name)}\\s*\\(`, 'g');
        while ((match = callRe.exec(source)) !== null) {
            const open = source.indexOf('{', match.index);
            if (open === -1) {
                continue;
            }
            const owners = spans
                .filter(([start]) => start === open)
                .sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]));
            for (const span of owners) {
                const parsed = tryParse(source.slice(span[0], span[1]));
                const args = parsed ? normalizeArguments(parsed) : null;
                if (args) {
                    found.push({ ...args, span });
                    break;
                }
            }
        }
    }

    // dedupe identical prompt+mode in source order, cap at three
    const seen = new Set();
    return found
        .sort((a, b) => a.span[0] - b.span[0])
        .filter((call) => {
            const key = `${call.mode}|${call.prompt}`;
            if (seen.has(key)) {
                return false;
            }
            seen.add(key);
            return true;
        }).slice(0, 3);
}

/**
 * Remove the call text (and any array wrapper left behind) from the message.
 * @param {string} text
 * @param {string|string[]} toolName
 * @returns {{calls: Array<{prompt: string, mode: number|null}>, text: string}}
 */
export function stripTextToolCalls(text, toolName) {
    const source = String(text || '');
    const calls = extractTextToolCalls(source, toolName);
    if (!calls.length) {
        return { calls: [], text: source };
    }
    /** @type {Array<[number, number]>} */
    const spans = calls.map((call) => call.span).sort((a, b) => b[0] - a[0]);
    let out = source;
    for (const [start, end] of spans) {
        out = out.slice(0, start) + out.slice(end);
    }
    out = out
        .replace(/```[a-zA-Z]*\s*```/g, '')      // fence left empty
        .replace(/\[\s*(?:,\s*)*\]/g, '')        // array wrapper left empty (even with commas)
        .replace(/^[\s,]+/, '')                  // leading separators
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { calls: calls.map(({ prompt, mode }) => ({ prompt, mode })), text: out };
}
