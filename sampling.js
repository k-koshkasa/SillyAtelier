/**
 * Sampling controls for the Krea 2 extension: ComfyUI vocabulary parsing,
 * workflow-introspection defaults, and the graph override pass.
 *
 * Deliberately free of DOM / SillyTavern globals so the exact code the panel
 * and the generation path run can be unit-tested in plain Node.
 *
 * ComfyUI's /object_info shape (server.py node_info()):
 *   { "<Class>": { input: { required: { <name>: [<choices>|"INT"|"FLOAT"|"STRING", {...meta}] },
 *                            optional: { ... } }, ... } }
 * Older builds inline the enum choices as spec[0]; newer ones use
 * ["COMBO", { options: [...] }]. Both are handled.
 */

/** Sampler nodes: KSampler, KSamplerAdvanced, CFGSampler, tiled/custom variants. */
export const SAMPLER_CLASS_RE = /sampler/i;
/** Nodes that carry the flow shift / sampling mode (AuraFlow, SD3, Flux). */
export const MODEL_SAMPLING_CLASS_RE = /^modelsampling/i;

/** Values shown when ComfyUI answers nothing at all (still runnable graphs). */
export const FALLBACK_VOCAB = {
    samplers: ['euler', 'euler_ancestral', 'heun', 'dpm_2', 'dpmpp_2m', 'dpmpp_2s_ancestral', 'dpmpp_sde', 'ddim', 'uni_pc'],
    schedulers: ['simple', 'sgm_uniform', 'karras', 'exponential', 'ddim_uniform', 'beta', 'normal', 'linear_quadratic', 'kl_optimal'],
    flowModes: ['flow', 'img_to_img_velocity'],
};

/** Sampler classes checked first for the vocabulary (all share the same lists). */
const SAMPLER_PREFERENCE = ['KSampler', 'KSamplerAdvanced', 'CFGSampler', 'KSamplerSelect', 'SamplerCustom'];

/** Dense step ladder for the dropdown (ComfyUI itself takes any INT >= 1). */
export const STEPS_LADDER = [
    ...Array.from({ length: 40 }, (_, i) => i + 1),
    45, 50, 60, 75, 100, 125, 150,
];

/** @param {unknown} spec object_info input spec */
export function specChoices(spec) {
    if (!Array.isArray(spec) || spec.length === 0) {
        return [];
    }
    if (Array.isArray(spec[0])) {
        return spec[0].filter((entry) => typeof entry === 'string');
    }
    const meta = spec[1];
    if (String(spec[0]).toUpperCase() === 'COMBO' && Array.isArray(meta?.options)) {
        return meta.options.filter((entry) => typeof entry === 'string');
    }
    return [];
}

/** @param {unknown} spec object_info input spec */
export function specMeta(spec) {
    return Array.isArray(spec) && spec[1] && typeof spec[1] === 'object' && !Array.isArray(spec[1])
        ? spec[1]
        : {};
}

/** Input spec by name, required first, then optional. */
export function nodeInput(nodeInfo, name) {
    const input = nodeInfo?.input ?? nodeInfo?.inputs ?? {};
    return input?.required?.[name] ?? input?.optional?.[name] ?? null;
}

/** @param {object} objectInfo full or scoped /object_info payload */
export function nodeChoices(objectInfo, className, name) {
    return specChoices(nodeInput(objectInfo?.[className], name));
}

/** Every string choice across the sampler classes, in preference order. */
export function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values ?? []) {
        if (typeof value !== 'string' || !value || seen.has(value)) {
            continue;
        }
        seen.add(value);
        out.push(value);
    }
    return out;
}

/**
 * Numeric range of the shift input declared by a model-sampling node.
 * @returns {{min: number, max: number, step: number, default: number}|null}
 */
export function shiftMeta(objectInfo) {
    for (const [className, info] of Object.entries(objectInfo ?? {})) {
        if (!MODEL_SAMPLING_CLASS_RE.test(className)) {
            continue;
        }
        const spec = nodeInput(info, 'shift');
        if (!spec) {
            continue;
        }
        const meta = specMeta(spec);
        return {
            min: Number.isFinite(Number(meta.min)) ? Number(meta.min) : 0,
            max: Number.isFinite(Number(meta.max)) ? Number(meta.max) : 100,
            step: Number.isFinite(Number(meta.step)) ? Number(meta.step) : 0.01,
            default: Number.isFinite(Number(meta.default)) ? Number(meta.default) : 1,
        };
    }
    return null;
}

/**
 * Build the dropdown vocabularies from whatever sources answered.
 * Later sources only fill gaps, so the most authoritative list wins.
 * @param {{objectInfo?: object, samplerNames?: string[], schedulerNames?: string[],
 *          flowModes?: string[]}} sources
 */
export function buildSamplingVocab({ objectInfo = {}, samplerNames = [], schedulerNames = [], flowModes = [] } = {}) {
    const samplerClasses = [
        ...SAMPLER_PREFERENCE.filter((name) => objectInfo?.[name]),
        ...Object.keys(objectInfo ?? {}).filter((name) => SAMPLER_CLASS_RE.test(name)),
    ];
    const fromInfo = (inputName) => {
        for (const className of samplerClasses) {
            const choices = nodeChoices(objectInfo, className, inputName);
            if (choices.length) {
                return choices;
            }
        }
        return [];
    };
    const samplers = uniqueStrings([...fromInfo('sampler_name'), ...samplerNames]);
    const schedulers = uniqueStrings([...fromInfo('scheduler'), ...schedulerNames]);
    let modes = uniqueStrings([...flowModes, ...nodeChoices(objectInfo, 'ModelSamplingAuraFlow', 'sampling')]);
    if (!modes.length) {
        modes = [...FALLBACK_VOCAB.flowModes];
    }
    return {
        samplers: samplers.length ? samplers : [...FALLBACK_VOCAB.samplers],
        schedulers: schedulers.length ? schedulers : [...FALLBACK_VOCAB.schedulers],
        flowModes: modes,
        shift: shiftMeta(objectInfo),
    };
}

/** True when a workflow input holds a literal number (not a link / placeholder). */
function literalNumber(value) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
    }
    return null;
}

function literalString(value) {
    return typeof value === 'string' && value.trim() !== '' && !value.startsWith('%') ? value.trim() : '';
}

/**
 * Read the sampling values a workflow file already carries, so the panel can
 * show them as the "workflow value" default instead of an empty option.
 * @param {object} graph ComfyUI API-format prompt graph
 * @returns {{steps: number, sampler: string, scheduler: string, shift: number,
 *            flow: string, samplerClass: string, shiftClass: string}}
 */
export function readWorkflowSampling(graph) {
    const out = {
        steps: 0,
        sampler: '',
        scheduler: '',
        shift: 0,
        flow: '',
        samplerClass: '',
        shiftClass: '',
    };
    for (const node of Object.values(graph ?? {})) {
        const className = String(node?.class_type ?? '');
        const inputs = node?.inputs;
        if (!inputs || typeof inputs !== 'object') {
            continue;
        }
        if (!out.samplerClass && SAMPLER_CLASS_RE.test(className)) {
            const steps = literalNumber(inputs.steps);
            const sampler = literalString(inputs.sampler_name);
            const scheduler = literalString(inputs.scheduler);
            if (steps !== null || sampler || scheduler) {
                out.samplerClass = className;
                out.steps = steps ?? 0;
                out.sampler = sampler;
                out.scheduler = scheduler;
            }
        }
        if (MODEL_SAMPLING_CLASS_RE.test(className)) {
            const shift = literalNumber(inputs.shift);
            const flow = literalString(inputs.sampling);
            if (shift !== null || flow) {
                out.shiftClass = className;
                out.shift = shift ?? 0;
                out.flow = flow;
            }
        }
    }
    return out;
}

function positiveInt(value) {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function positiveFloat(value) {
    const parsed = Number.parseFloat(String(value ?? ''));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function cleanName(value) {
    return typeof value === 'string' && value.trim() !== '' && !value.startsWith('%') ? value.trim() : '';
}

/**
 * Normalise the panel settings into the numbers/strings the graph wants.
 * 0 / '' mean "leave whatever the workflow baked in".
 * @param {{steps?: unknown, sampler?: unknown, scheduler?: unknown, shift?: unknown, flow?: unknown}} raw
 */
export function normalizeSampling(raw = {}) {
    return {
        steps: Math.min(positiveInt(raw.steps), 150),
        sampler: cleanName(raw.sampler),
        scheduler: cleanName(raw.scheduler),
        shift: Math.min(positiveFloat(raw.shift), 100),
        flow: cleanName(raw.flow),
    };
}

/**
 * Write one explicit seed into every sampler node that declares a seed input
 * (`seed` on KSampler, `noise_seed` on KSamplerAdvanced / SamplerCustom).
 * Echo uses this so takes differ even when the workflow has no %seed%
 * placeholder; a linked input (an array) is left alone.
 * @param {object} graph ComfyUI API-format prompt graph (mutated in place)
 * @param {number} seed non-negative integer
 * @returns {string[]} labels of the inputs that were overridden
 */
export function applySeedSetting(graph, seed) {
    const n = Number(seed);
    if (!Number.isFinite(n) || n < 0) {
        return [];
    }
    const value = Math.trunc(n);
    const touched = [];
    for (const [id, node] of Object.entries(graph ?? {})) {
        if (!SAMPLER_CLASS_RE.test(String(node?.class_type ?? ''))) {
            continue;
        }
        const inputs = node?.inputs;
        if (!inputs || typeof inputs !== 'object') {
            continue;
        }
        // Sampler seed inputs are literals (`seed` on KSampler, `noise_seed` on
        // KSamplerAdvanced / SamplerCustom). A linked input (array) is left alone.
        for (const key of ['seed', 'noise_seed']) {
            if (!(key in inputs) || Array.isArray(inputs[key])) {
                continue;
            }
            inputs[key] = value;
            touched.push(`${id}.${key}`);
        }
    }
    return touched;
}

/**
 * Write the chosen sampling values into every sampler / model-sampling node.
 * Only inputs the node already declares are touched, so a CFGSampler (no
 * `scheduler`) never grows an input ComfyUI would reject.
 * @param {object} graph ComfyUI API-format prompt graph (mutated in place)
 * @param {object} sampling normalised sampling settings
 * @returns {string[]} labels of the inputs that were overridden
 */
export function applySamplingSettings(graph, sampling) {
    const want = normalizeSampling(sampling);
    const touched = [];
    for (const [id, node] of Object.entries(graph ?? {})) {
        const className = String(node?.class_type ?? '');
        const inputs = node?.inputs;
        if (!inputs || typeof inputs !== 'object') {
            continue;
        }
        if (SAMPLER_CLASS_RE.test(className)) {
            if (want.steps && 'steps' in inputs) {
                inputs.steps = want.steps;
                touched.push(`${id}.steps`);
            }
            if (want.sampler && 'sampler_name' in inputs) {
                inputs.sampler_name = want.sampler;
                touched.push(`${id}.sampler_name`);
            }
            if (want.scheduler && 'scheduler' in inputs) {
                inputs.scheduler = want.scheduler;
                touched.push(`${id}.scheduler`);
            }
            continue;
        }
        if (MODEL_SAMPLING_CLASS_RE.test(className)) {
            if (want.shift && 'shift' in inputs) {
                inputs.shift = want.shift;
                touched.push(`${id}.shift`);
            }
            if (want.flow && 'sampling' in inputs) {
                inputs.sampling = want.flow;
                touched.push(`${id}.sampling`);
            }
        }
    }
    return touched;
}
