/**
 * ComfyUI graph surgery for Krea 2, with no assumptions about the workflow.
 *
 * Rules this module lives by:
 *   - nothing is found by node id; classes and links only;
 *   - no model, VAE, size, sampler or step value is written unless the caller
 *     passes it explicitly (empty string / null = leave the workflow alone);
 *   - a %placeholder% that has no value is an error with a message naming the
 *     setting, never a silent fallback;
 *   - reference wiring adds nodes and rewires exactly one positive input.
 *
 * DOM-free; unit-tested in test/graph.test.mjs.
 */

export const SAMPLER_CLASSES = ['KSampler', 'KSamplerAdvanced', 'SamplerCustom'];
export const TEXT_CLASSES = [
    'CLIPTextEncode',
    'CLIPTextEncodeSDXL',
    'CLIPTextEncodeFlux',
    'T5TextEncode',
    'TextEncodeQwenImageEdit',
    'TextEncodeQwenImageEditPlus',
    'Krea2RefsEncode',
    'Krea2EditGroundedEncode',
];

/**
 * Is this node a prompt encoder? Known classes pass; any other node that
 * exposes a `text` string or a `clip` link is accepted too, so workflows with
 * newer / custom encoders are not rejected by a closed whitelist.
 * @param {any} node
 */
export function isTextEncoderNode(node) {
    if (!node || typeof node !== 'object') {
        return false;
    }
    if (TEXT_CLASSES.includes(node.class_type)) {
        return true;
    }
    const inputs = node.inputs || {};
    return typeof inputs.text === 'string' || Array.isArray(inputs.clip) || typeof inputs.clip === 'string';
}
export const CLIP_LOADER_CLASSES = ['CLIPLoader', 'CLIPLoaderGGUF', 'DualCLIPLoader'];
export const UNET_INPUTS = {
    UNETLoader: 'unet_name',
    UnetLoader: 'unet_name',
    UnetLoaderGGUF: 'unet_name',
    CheckpointLoaderSimple: 'ckpt_name',
};

/**
 * Reference-capable encoder nodes in preference order. This is only a search
 * order: the wiring is read from the node's own /object_info entry
 * (profileFromObjectInfo), so ANY node that takes a clip + prompt + one or more
 * IMAGE inputs works — Krea 2 Refs Encode is just the first one we look for.
 * The user can override the class in Settings (refs_node).
 */
export const REF_ENCODER_CANDIDATES = [
    'Krea2RefsEncode',
    'TextEncodeQwenImageEditPlus',
    'TextEncodeQwenImageEdit',
    'Krea2EditGroundedEncode',
];

/** Natural order so image2 comes before image10. */
function naturalCompare(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** @param {any} spec one input entry of /object_info */
function inputKind(spec) {
    const raw = Array.isArray(spec) ? spec[0] : spec;
    return typeof raw === 'string' ? raw.toUpperCase() : '';
}

/**
 * Build a reference-encoder wiring profile from a node's /object_info entry.
 *
 * The profile is everything wireRefs needs to know about the encoder node:
 * which inputs accept IMAGEs (in order), whether it has per-image detail
 * inputs, whether it needs a VAE link. It returns null when the node does not
 * exist or accepts no IMAGE input — it cannot carry references then.
 *
 * @param {any} info payload of GET /object_info/<className>
 * @param {string} className
 * @returns {{nodeClass:string, imageInputs:string[], detailInputs:string[], needsVae:boolean, needsClip:boolean, hasPrompt:boolean}|null}
 */
export function profileFromObjectInfo(info, className) {
    const node = info?.[className];
    if (!node || typeof node !== 'object') {
        return null;
    }
    const spec = { ...(node.input?.required || {}), ...(node.input?.optional || {}) };
    const keys = Object.keys(spec);
    const imageInputs = keys
        .filter((key) => /^image/i.test(key) && inputKind(spec[key]) === 'IMAGE')
        .sort(naturalCompare);
    if (!imageInputs.length) {
        return null;
    }
    const detailInputs = keys
        .filter((key) => /^detail/i.test(key) && inputKind(spec[key]) === 'INT')
        .sort(naturalCompare);
    return {
        nodeClass: className,
        imageInputs,
        detailInputs,
        needsVae: keys.includes('vae'),
        needsClip: keys.includes('clip'),
        hasPrompt: keys.includes('prompt'),
    };
}

/**
 * The wiring profile for an encoder whose /object_info was not read (unit
 * tests, or a workflow-level default): the classic multi-image shape
 * image1..4 + detail1..4 (Krea2RefsEncode and nodes that copied its contract).
 * @param {string} [nodeClass]
 */
export function fallbackRefProfile(nodeClass = 'Krea2RefsEncode') {
    return {
        nodeClass,
        imageInputs: ['image1', 'image2', 'image3', 'image4'],
        detailInputs: ['detail1', 'detail2', 'detail3', 'detail4'],
        needsVae: false,
        needsClip: true,
        hasPrompt: true,
    };
}

/** @param {Record<string, any>} graph */
export function nodeIds(graph) {
    return Object.keys(graph || {});
}

/** @param {Record<string, any>} graph @param {string[]} classes */
export function findByClass(graph, classes) {
    return Object.entries(graph || {}).filter(([, node]) => classes.includes(node?.class_type));
}

/** @param {any} link @returns {[string, number]|null} */
function asLink(link) {
    return Array.isArray(link) && link.length === 2 ? [String(link[0]), Number(link[1])] : null;
}

/**
 * Walk a graph and report what is missing or unexpected. Never repairs.
 * @param {Record<string, any>} graph
 * @param {{needsRefs?:boolean}} [options]
 * @returns {{problems:string[], notes:string[], samplers:Array, withPrompt:Array}}
 */
export function inspect(graph, options = {}) {
    const problems = [];
    const notes = [];
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
        return { problems: ['workflow is not an API-format graph (object of nodes)'], notes, samplers: [], withPrompt: [] };
    }
    const samplers = findByClass(graph, SAMPLER_CLASSES);
    if (!samplers.length) {
        problems.push(`no sampler node (${SAMPLER_CLASSES.join(' / ')}) in the workflow`);
    }

    const withPrompt = samplers.filter(([, node]) => {
        const link = asLink(node.inputs?.positive);
        return Boolean(link) && isTextEncoderNode(graph[link[0]]);
    });
    if (samplers.length && !withPrompt.length) {
        problems.push('no sampler positive input is fed by a text encode node '
            + `(${TEXT_CLASSES.join(' / ')})`);
    }
    if (withPrompt.length > 1) {
        notes.push(`${withPrompt.length} samplers share the prompt; only the first sampled stage gets references`);
    }

    if (options.needsRefs) {
        const clip = findClipLoader(graph, withPrompt[0]?.[1]);
        if (!clip) {
            problems.push('references need a CLIPLoader feeding the text encoder, and none was found');
        }
    }
    return { problems, notes, samplers, withPrompt };
}

/** @param {Record<string, any>} graph @param {any} textNode */
export function findClipLoader(graph, textNode) {
    const link = asLink(textNode?.inputs?.clip);
    if (link && CLIP_LOADER_CLASSES.includes(graph[link[0]]?.class_type)) {
        return [link[0], graph[link[0]]];
    }
    const loaders = findByClass(graph, CLIP_LOADER_CLASSES);
    if (!loaders.length) {
        return null;
    }
    const krea = loaders.find(([, node]) => isKrea2Clip(node));
    return krea || loaders[0];
}

/** @param {any} node */
export function isKrea2Clip(node) {
    return String(node?.inputs?.type ?? '').toLowerCase() === 'krea2';
}

/** @param {Record<string, any>} graph */
function nextId(graph) {
    const numeric = Object.keys(graph).map((k) => Number(k)).filter((n) => Number.isFinite(n));
    let max = numeric.length ? Math.max(...numeric) : 0;
    return { next: () => String(++max) };
}

/**
 * Which sampler gets the references: the earliest stage that reads the prompt.
 * @param {Array<[string, any]>} withPrompt
 * @returns {{target:[string, any]|null, others:Array}}
 */
export function pickSamplerStage(withPrompt) {
    if (!withPrompt.length) {
        return { target: null, others: [] };
    }
    const startOf = (node) => Number(node?.inputs?.start_at_step ?? 0);
    const sorted = [...withPrompt].sort((a, b) => startOf(a[1]) - startOf(b[1]) || Number(a[0]) - Number(b[0]));
    return { target: sorted[0], others: sorted.slice(1) };
}

/**
 * Add LoadImage + reference-encode nodes and rewire the sampler's positive.
 *
 * The encoder is described by `profile` (profileFromObjectInfo) so the same
 * code wires Krea 2 Refs Encode (clip + prompt + image1..4 + detail1..4), the
 * Qwen image-edit encoders (clip + prompt + vae + image1..3) or any other node
 * that declares IMAGE inputs. Without a profile the classic image1..4 shape is
 * assumed for `nodeClass`.
 * @param {Record<string, any>} graph
 * @param {{refs:Array<{name:string, detail?:number|null}>, nodeClass?:string, profile?:any}} options
 */
export function wireRefs(graph, { refs, nodeClass = 'Krea2RefsEncode', profile = null }) {
    if (!Array.isArray(refs) || !refs.length) {
        return { graph, ids: [], info: null };
    }
    const report = inspect(graph, { needsRefs: true });
    if (report.problems.length) {
        throw new Error(report.problems.join('; '));
    }
    const { target } = pickSamplerStage(report.withPrompt);
    if (!target) {
        throw new Error('no sampler is fed by a text encode node; cannot attach references');
    }
    const [samplerId, sampler] = target;
    const textId = String(sampler.inputs.positive[0]);
    const textNode = graph[textId];
    const plan = profile && Array.isArray(profile.imageInputs)
        ? profile
        : fallbackRefProfile(nodeClass);
    const encoderClass = plan.nodeClass || nodeClass;
    const clip = plan.needsClip === false ? null : findClipLoader(graph, textNode);
    if (plan.needsClip !== false && !clip) {
        throw new Error('no CLIPLoader feeds the text encoder; cannot attach references');
    }
    const capacity = Math.min(4, plan.imageInputs.length);
    if (refs.length > capacity) {
        throw new Error(`the reference encoder ${encoderClass} takes at most ${capacity} image${capacity === 1 ? '' : 's'}`);
    }
    let vaeId = null;
    if (plan.needsVae) {
        const vae = findByClass(graph, ['VAELoader'])[0];
        if (!vae) {
            throw new Error(`the reference encoder ${encoderClass} needs a VAE input — add a VAELoader to the workflow`);
        }
        vaeId = vae[0];
    }

    const alloc = nextId(graph);
    const loadIds = [];
    const encId = alloc.next();
    const inputs = {
        prompt: String(textNode.inputs?.text ?? textNode.inputs?.prompt ?? ''),
    };
    if (clip) {
        inputs.clip = [clip[0], 0];
    }
    if (vaeId) {
        inputs.vae = [vaeId, 0];
    }
    refs.forEach((ref, index) => {
        if (index >= capacity) {
            throw new Error(`the reference encoder ${encoderClass} takes at most ${capacity} image${capacity === 1 ? '' : 's'}`);
        }
        const loadId = alloc.next();
        graph[loadId] = { class_type: 'LoadImage', inputs: { image: ref.name } };
        loadIds.push(loadId);
        inputs[plan.imageInputs[index]] = [loadId, 0];
        const detailKey = plan.detailInputs?.[index];
        if (detailKey && Number.isFinite(ref.detail) && ref.detail > 0) {
            inputs[detailKey] = Number(ref.detail);
        }
    });
    graph[encId] = { class_type: encoderClass, inputs };
    sampler.inputs.positive = [encId, 0];

    return {
        graph,
        ids: [encId, ...loadIds],
        info: { encId, loadIds, textId, clipId: clip?.[0] ?? null, samplerId, rewired: refs.length, nodeClass: encoderClass },
    };
}

/**
 * Write model/clip overrides, but only the ones the caller supplied.
 * @param {Record<string, any>} graph
 * @param {{clip_name?:string, unet_name?:string}} overrides
 */
/**
 * Model/checkpoint loader nodes that actually feed a sampler's `model` chain.
 * @param {Record<string, any>} graph
 * @param {string[]} classes loader class names
 */
function loadersFeedingSamplers(graph, classes) {
    /** @type {Map<string, any>} */
    const found = new Map();
    const seen = new Set();
    /** @param {any} id */
    const visit = (id) => {
        const key = String(id);
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        const node = graph[key];
        if (!node || typeof node !== 'object') {
            return;
        }
        if (classes.includes(node.class_type)) {
            found.set(key, node);
            return;
        }
        const modelLink = asLink(node.inputs?.model);
        if (modelLink) {
            visit(modelLink[0]);
        }
    };
    for (const [, sampler] of findByClass(graph, SAMPLER_CLASSES)) {
        const link = asLink(sampler.inputs?.model);
        if (link) {
            visit(link[0]);
        }
    }
    return found;
}

/**
 * Write model/clip overrides, but only the ones the caller supplied and only
 * into the loaders that feed the picture: the CLIPLoader(s) behind the prompt
 * encoder(s) and the model loader(s) behind the sampler(s). A graph with a
 * second, unrelated loader (a detailer pass, a helper encoder) is left alone;
 * when nothing is reachable the override is skipped with a note instead of
 * being written into every loader.
 * @param {Record<string, any>} graph
 * @param {{clip_name?:string, unet_name?:string}} overrides
 * @param {{promptNodes?: Array<any>, notes?: string[]}} [options]
 */
export function applyOverrides(graph, overrides = {}, { promptNodes = [], notes = [] } = {}) {
    const applied = [];
    const clipName = String(overrides.clip_name ?? '').trim();
    if (clipName) {
        /** @type {Map<string, any>} */
        const targets = new Map();
        for (const entry of promptNodes || []) {
            const node = Array.isArray(entry) ? entry[1] : entry;
            const clip = findClipLoader(graph, node);
            if (clip) {
                targets.set(clip[0], clip[1]);
            }
        }
        if (!targets.size) {
            const all = findByClass(graph, CLIP_LOADER_CLASSES);
            if (all.length === 1) {
                targets.set(all[0][0], all[0][1]);
            }
            else if (all.length > 1) {
                notes.push(`clip override skipped: ${all.length} CLIPLoaders and none feeds the prompt encoder`);
            }
        }
        for (const [id, node] of targets) {
            if (node.inputs) {
                node.inputs.clip_name = clipName;
                applied.push(`${id}:clip_name`);
            }
        }
    }
    const unetName = String(overrides.unet_name ?? '').trim();
    if (unetName) {
        /** @type {Map<string, any>} */
        const targets = loadersFeedingSamplers(graph, Object.keys(UNET_INPUTS));
        if (!targets.size) {
            const all = Object.entries(graph).filter(([, node]) => UNET_INPUTS[/** @type {any} */ (node)?.class_type]);
            if (all.length === 1) {
                targets.set(all[0][0], all[0][1]);
            }
            else if (all.length > 1) {
                notes.push(`model override skipped: ${all.length} model loaders and none feeds a sampler`);
            }
        }
        for (const [id, node] of targets) {
            const key = UNET_INPUTS[/** @type {any} */ (node.class_type)];
            if (key && node.inputs) {
                node.inputs[key] = unetName;
                applied.push(`${id}:${key}`);
            }
        }
    }
    return applied;
}

/**
 * The seed to write for a %seed% placeholder. Empty ('' / null / undefined)
 * and negative numbers mean "random" — Number(null) === 0 must never turn a
 * blank field into seed 0. `rand` is injectable for tests.
 * @param {any} value
 * @param {() => number} [rand]
 * @returns {number}
 */
export function resolveSeed(value, rand = Math.random) {
    const randomSeed = () => Math.round(rand() * Number.MAX_SAFE_INTEGER);
    if (value === '' || value === null || value === undefined) {
        return randomSeed();
    }
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : randomSeed();
}

/** Default number of pictures one Echo draw renders (same prompt, different seeds). */
export const ECHO_TAKES = 3;
/** Upper bound for the Echo takes setting. */
export const ECHO_MAX_TAKES = 99;

/**
 * The Echo takes setting as an integer in 1..ECHO_MAX_TAKES. Empty, NaN or
 * non-positive values fall back to the default of 3.
 * @param {any} value
 * @returns {number}
 */
export function normalizeEchoCount(value) {
    if (value === '' || value === null || value === undefined) {
        return ECHO_TAKES;
    }
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 1) {
        return ECHO_TAKES;
    }
    return Math.min(n, ECHO_MAX_TAKES);
}

/**
 * The seeds for one Echo batch: `count` distinct seeds. A fixed seed in the
 * panel starts the run at that value (seed, seed+1, seed+2, …) so an Echo batch
 * is reproducible; an empty or negative seed draws random seeds, kept distinct
 * from each other. `rand` is injectable for tests.
 * @param {number} [count]
 * @param {any} [value] the panel's Seed setting
 * @param {() => number} [rand]
 * @returns {number[]}
 */
export function echoSeeds(count = ECHO_TAKES, value = '', rand = Math.random) {
    const total = Math.max(1, Math.trunc(Number(count)) || ECHO_TAKES);
    const fixed = value !== '' && value !== null && value !== undefined
        && Number.isFinite(Number(value)) && Number(value) >= 0;
    const first = resolveSeed(value, rand);
    const seeds = [first];
    while (seeds.length < total) {
        const candidate = fixed ? first + seeds.length : resolveSeed('', rand);
        seeds.push(seeds.includes(candidate) ? seeds[seeds.length - 1] + 1 : candidate);
    }
    return seeds;
}

const REQUIRED = {
    '%prompt%': 'prompt',
    '%width%': 'width (Short side)',
    '%height%': 'height (Long side)',
    '%steps%': 'Steps',
    '%sampler%': 'Sampler',
    '%scheduler%': 'Scheduler',
};

/**
 * Replace %placeholders% with the values given. Unresolved placeholders that
 * the extension is supposed to fill are an error, not a default. The graph is
 * only written once every placeholder has a value, so a failed call leaves it
 * untouched.
 * @param {Record<string, any>} graph
 * @param {Record<string, any>} values
 * @param {Map<string,string>} [custom]
 */
export function fillPlaceholders(graph, values, custom = new Map()) {
    /** @type {Array<[any, string, any]>} */
    const edits = [];
    const missing = new Set();

    for (const node of Object.values(graph)) {
        const inputs = node?.inputs;
        if (!inputs) {
            continue;
        }
        for (const [key, value] of Object.entries(inputs)) {
            if (typeof value !== 'string') {
                continue;
            }
            if (value === '%prompt%') {
                if (values.prompt == null || values.prompt === '') {
                    missing.add('%prompt%');
                }
                else {
                    edits.push([inputs, key, values.prompt]);
                }
                continue;
            }
            if (value === '%width%' || value === '%height%') {
                const wanted = value === '%width%' ? values.width : values.height;
                if (!Number.isFinite(Number(wanted)) || Number(wanted) <= 0) {
                    missing.add(value);
                }
                else {
                    edits.push([inputs, key, Number(wanted)]);
                }
                continue;
            }
            if (value === '%seed%') {
                edits.push([inputs, key, resolveSeed(values.seed)]);
                continue;
            }
            if (value === '%steps%' || value === '%sampler%' || value === '%scheduler%'
                || value === '%shift%' || value === '%flow%' || value === '%sampling%') {
                const map = {
                    '%steps%': 'steps', '%sampler%': 'sampler', '%scheduler%': 'scheduler',
                    '%shift%': 'shift', '%flow%': 'flow', '%sampling%': 'flow',
                };
                const supplied = values[map[value]];
                if (supplied == null || supplied === '' || supplied === 0) {
                    missing.add(value);
                }
                else {
                    edits.push([inputs, key, supplied]);
                }
                continue;
            }
            if (custom.has(value)) {
                edits.push([inputs, key, custom.get(value)]);
            }
        }
    }

    if (missing.size) {
        const names = [...missing].map((token) => REQUIRED[token] || token.replaceAll('%', ''));
        throw new Error(`workflow needs a value for: ${names.join(', ')} — set it in the SillyAtelier panel `
            + `(the extension no longer substitutes defaults)`);
    }
    for (const [inputs, key, next] of edits) {
        inputs[key] = next;
    }
    return graph;
}

/**
 * Full preparation: placeholders, explicit overrides, reference wiring.
 * @param {Record<string, any>} graph
 * @param {{
 *   values: Record<string, any>, overrides?: {clip_name?:string, unet_name?:string},
 *   refs?: Array<{name:string, detail?:number|null}>, nodeClass?:string,
 *   custom?: Map<string,string>
 * }} options
 */
export function prepare(graph, options) {
    const { values, overrides = {}, refs = [], nodeClass, profile, custom } = options;
    const report = inspect(graph, { needsRefs: refs.length > 0 });
    if (report.problems.length) {
        throw new Error(report.problems.join('; '));
    }
    const applied = applyOverrides(graph, overrides, { promptNodes: report.withPrompt, notes: report.notes });
    fillPlaceholders(graph, values, custom);

    let refInfo = null;
    let refIds = [];
    if (refs.length) {
        const wired = wireRefs(graph, { refs, nodeClass, profile });
        refInfo = wired.info;
        refIds = wired.ids;
    }
    return { graph, notes: report.notes, applied, refInfo, refIds };
}

/** Merged text prompt + clauses, in wiring order. */
export function composePrompt(prompt, clauses) {
    const body = String(prompt ?? '').trim();
    const extra = (clauses || []).filter(Boolean).join(' ');
    return extra ? `${body} ${extra}`.trim() : body;
}
