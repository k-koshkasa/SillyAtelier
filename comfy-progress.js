// ============================================================================
// What ComfyUI is doing, for the status line.
//
// SillyTavern's own `/api/sd/comfy/generate` route is blind: it posts the prompt
// and polls `/history` until the image exists, so it can tell the client nothing
// about the run. ComfyUI's own interface gets its progress over a WebSocket, and
// that socket is the only place the *stage* and the *step count* exist:
//
//   {"type":"execution_start", "data":{"prompt_id":"…"}}
//   {"type":"executing",      "data":{"node":"8","prompt_id":"…"}}
//   {"type":"progress_state", "data":{"prompt_id":"…","nodes":{"8":{"value":3,"max":8,"state":"running"}}}}
//   {"type":"execution_success","data":{"prompt_id":"…"}}
//
// Two facts decide the design, both read from the installed ComfyUI (0.46.3,
// server.py / execution.py / comfy_execution/progress.py):
//
// 1. Per-node events go ONLY to the socket whose id matches the prompt's
//    `client_id` (`execution.py`: `self.server.client_id = extra_data["client_id"]`,
//    then `send_sync(event, data, self.server.client_id)`). A prompt posted
//    without one broadcasts nothing at all. So this module owns a client id, and
//    the caller must put it in the prompt body — that is why `clientId` is public.
// 2. `progress_state` carries the running nodes with `value`/`max`, which is the
//    sampler's step counter; older builds send a flat `progress` instead. Both
//    are read here.
//
// A WebSocket is not subject to CORS, so the page can watch ComfyUI directly
// even though ST proxies the prompt. No ComfyUI setting, no new ST route.
// ============================================================================

/** Node class -> the stage it belongs to. Order matters: first match wins.
 * @type {Array<[RegExp, string]>} */
const STAGE_RULES = [
    [/VAE(De|En)code|VAEDecodeTiled|VAEEncodeTiled|VAEEncodeForInpaint/i, 'vae'],
    [/TextEncode|T5TextEncode|CLIPTextEncode/i, 'encode'],
    // the sampler itself, not the model patches whose names also say "sampling"
    [/^KSampler|^Sampler(Custom|Euler|DPM|LMS|UniPC|DDIM|Heun|IPNDM|SEED|LCM)/i, 'diffusion'],
    [/SaveImage|PreviewImage|SaveAnimated|SaveVideo|VHS_VideoCombine|SaveAudio/i, 'save'],
    [/Loader|Checkpoint|Lora|ControlNet|Upscale|EmptyLatent|ModelSampling|Conditioning|ImageScale|Latent|Noise|Guider|Sigmas/i, 'prepare'],
];

/**
 * @param {string} classType a ComfyUI node class
 * @returns {'prepare'|'encode'|'diffusion'|'vae'|'save'|'other'}
 */
export function stageForClass(classType) {
    const name = String(classType || '');
    if (!name) return 'other';
    for (const [pattern, stage] of STAGE_RULES) {
        if (pattern.test(name)) return stage;
    }
    return 'other';
}

/**
 * @param {Record<string, {class_type?: string, inputs?: any}>} graph API-format graph
 * @returns {Map<string, {id: string, stage: string, cls: string}>} node id -> stage
 */
export function graphStages(graph) {
    const map = new Map();
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return map;
    for (const [id, node] of Object.entries(graph)) {
        const key = String(id);
        const classType = String(node?.class_type || '');
        map.set(key, { id: key, stage: stageForClass(classType), cls: classType });
    }
    return map;
}

/**
 * The sampler's step count, before ComfyUI reports one: `steps` on the first
 * diffusion node that declares it.
 * @param {Record<string, any>} graph
 * @returns {number} 0 when the graph does not say
 */
export function samplerSteps(graph) {
    if (!graph || typeof graph !== 'object') return 0;
    for (const node of Object.values(graph)) {
        if (stageForClass(node?.class_type) !== 'diffusion') continue;
        const steps = Number(node?.inputs?.steps);
        if (Number.isFinite(steps) && steps > 0) return steps;
    }
    return 0;
}

/**
 * @param {string} stage
 * @param {{value?: number, max?: number, cls?: string}} [detail]
 * @returns {string} the words that go on the bar
 */
export function stageText(stage, detail = {}) {
    const value = Number(detail.value) || 0;
    const max = Number(detail.max) || 0;
    switch (stage) {
        case 'queued':
            return 'queued';
        case 'start':
            return 'preparing the graph';
        case 'prepare':
            return 'loading the models';
        case 'encode':
            return 'encoding the prompt';
        case 'diffusion':
            return max > 0 ? `diffusion ${Math.min(value, max)}/${max}` : 'diffusion';
        case 'vae':
            return 'decoding the image';
        case 'save':
            return 'saving the image';
        default:
            return detail.cls ? String(detail.cls) : 'working';
    }
}

/** Where each stage sits in the run: the line only ever moves forward. */
const STAGE_RANK = { queued: -1, start: 0, other: 1, prepare: 2, encode: 3, diffusion: 4, vae: 5, save: 6 };

/**
 * The body ComfyUI's `/prompt` takes: the graph, plus our client id so ComfyUI
 * routes that prompt's events to our socket (`server.py` reads `json_data
 * ["client_id"]` into `extra_data`, `execution.py` sets `server.client_id` from
 * it). SillyTavern's `/api/sd/comfy/generate` forwards this string untouched.
 * @param {Record<string, any>} graph the API-format graph
 * @param {string|null} clientId
 * @returns {string} JSON, ready for `prompt` in ST's generate body
 */
export function comfyPromptBody(graph, clientId) {
    const body = { prompt: graph };
    if (clientId) body.client_id = String(clientId);
    return JSON.stringify(body);
}

/**
 * `http://host:port` -> `ws://host:port/ws?clientId=…` (https -> wss).
 * @param {string} baseUrl the ComfyUI URL Krea 2 is configured with
 * @param {string} clientId
 * @returns {string} '' when no URL is configured or it cannot be parsed
 */
export function comfyWsUrl(baseUrl, clientId) {
    const raw = String(baseUrl || '').trim();
    let url;
    try {
        url = new URL(raw);
    } catch {
        return '';
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/ws`;
    url.search = `?clientId=${encodeURIComponent(clientId)}`;
    url.hash = '';
    return url.toString();
}

/** A client id ComfyUI will route this prompt's events to. */
export function comfyClientId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return `krea2-${rand}`;
}

/**
 * Follow one generation on ComfyUI's socket.
 *
 * `start(graph)` is called with the exact graph being submitted (so node ids map
 * to classes), and `clientId` must travel in the prompt body. Every failure is
 * silent: with no socket the caller keeps its own timer line.
 *
 * @param {{
 *   url: string,
 *   onStage?: (text: string) => void,
 *   open?: (wsUrl: string) => any,
 *   makeId?: () => string,
 * }} options
 */
export function createComfyProgress({ url = '', onStage = () => {}, open, makeId = comfyClientId } = {}) {
    const clientId = makeId();
    /** @type {any} */
    let socket = null;
    /** @type {Map<string, {stage: string, cls: string}>} */
    let stages = new Map();
    let graphSteps = 0;
    let text = '';
    let live = false;
    let stopped = false;
    /** @type {string|null} */
    let promptId = null;
    let stageRank = -Infinity;
    /** The sampler currently counting; a second one (hires pass) starts its own.
     * @type {string|null} */
    let diffusionNode = null;
    let sawProgress = false;

    /** @param {string} next */
    function emit(next) {
        if (!next || next === text) return;
        text = next;
        try {
            onStage(next);
        } catch {
            /* a bar that throws must not stop the watch */
        }
    }

    /**
     * Move the line to a stage, never backwards: ComfyUI runs a few instant
     * "prepare" nodes after the text encoder, and the line would otherwise flick
     * back to "loading the models" just before the sampler starts.
     * @param {string} stage
     * @param {{value?: number, max?: number, cls?: string}} [detail]
     */
    function emitStage(stage, detail = {}) {
        const rank = /** @type {Record<string, number>} */ (STAGE_RANK)[stage] ?? STAGE_RANK.other;
        if (rank < stageRank) return;
        stageRank = rank;
        emit(stageText(stage, detail));
    }

    /**
     * Resolve a progress frame's node to its stage. ComfyUI keys `progress_state`
     * nodes by id and also carries display/real ids (subgraph workflows); try each
     * before giving up.
     * @param {string} key
     * @param {any} state
     * @returns {{id: string, stage: string, cls: string}|null}
     */
    function progressInfo(key, state) {
        for (const candidate of [key, state?.node_id, state?.display_node_id, state?.real_node_id]) {
            if (candidate === undefined || candidate === null || candidate === '') continue;
            const info = stages.get(String(candidate));
            if (info) return { id: String(candidate), stage: info.stage, cls: info.cls };
        }
        return null;
    }

    function finish() {
        stopped = true;
        try {
            socket?.close?.();
        } catch {
            /* already gone */
        }
        socket = null;
        live = false;
    }

    /** @param {string} payload one JSON frame from ComfyUI */
    function handle(payload) {
        if (stopped) return;
        let message;
        try {
            message = JSON.parse(String(payload ?? ''));
        } catch {
            return;
        }
        const type = String(message?.type || '');
        const data = message?.data ?? {};

        if (type === 'status') {
            // on connect: anything still in the queue is ahead of us
            if (!promptId) {
                const ahead = Number(data?.status?.exec_info?.queue_remaining);
                if (ahead > 0) emitStage('queued', { value: ahead });
            }
            return;
        }
        if (type === 'execution_start') {
            promptId = String(data.prompt_id || '') || promptId;
            emitStage('start');
            return;
        }
        // another client's generation on the same ComfyUI: not ours
        if (data.prompt_id && promptId && String(data.prompt_id) !== promptId) return;

        if (type === 'executing') {
            const node = data.node;
            if (node === null || node === undefined) {
                finish();
                return;
            }
            const info = stages.get(String(node));
            if (!info) {
                emitStage('other');
                return;
            }
            if (info.stage === 'diffusion') {
                // ComfyUI re-announces the sampler per step (and again for a hires
                // pass): only a DIFFERENT sampler starts a new 0/N count, and only
                // when no step has been reported for it yet.
                const id = String(node);
                if (id !== diffusionNode) {
                    diffusionNode = id;
                    sawProgress = false;
                }
                if (!sawProgress) {
                    emitStage('diffusion', { max: graphSteps, value: 0 });
                }
                return;
            }
            emitStage(info.stage, { cls: info.cls });
            return;
        }
        if (type === 'progress_state') {
            // ComfyUI broadcasts the state of EVERY non-pending node here, and
            // seeds each node at max=1 when it starts (progress.py start_progress);
            // a loader that finishes sits at {value:1, max:1}. Labelling that
            // "diffusion" is what made the bar claim "diffusion 1/1" while the text
            // encoder was still running. Resolve the reporting node's real stage
            // instead, and let only the sampler drive the step counter.
            const nodes = data.nodes || {};
            let best = null;
            for (const [key, state] of Object.entries(nodes)) {
                const st = state?.state;
                if (st === 'finished') {
                    // Finished nodes do not drive the line — except the tracked
                    // sampler's own final frame, which completes the step count.
                    if (diffusionNode === null || String(key) !== String(diffusionNode)) continue;
                } else if (st && st !== 'running') {
                    continue;
                }
                const max = Number(state?.max) || 0;
                if (max <= 0) continue;
                const value = Number(state?.value) || 0;
                if (!best || max > best.max) best = { key, max, value, state };
            }
            if (!best) return;
            const info = progressInfo(best.key, best.state);
            if (!info) return; // a node this graph does not contain: say nothing
            if (info.stage === 'diffusion') {
                if (info.id !== diffusionNode) {
                    diffusionNode = info.id;
                    sawProgress = false;
                }
                sawProgress = true;
                // max=1 right at the start is the start_progress seed, not a step
                // count; fall back to the graph's declared steps for the total.
                const max = best.max > 1 ? best.max : (graphSteps || best.max);
                emitStage('diffusion', { value: best.value, max });
                return;
            }
            emitStage(info.stage, { cls: info.cls });
            return;
        }
        if (type === 'progress') {
            // The flat frame names its node (the main.py progress hook); resolve
            // it the same way rather than assuming the sampler.
            const info = data.node !== undefined && data.node !== null
                ? (stages.get(String(data.node)) || null)
                : null;
            if (!info) return;
            const max = Number(data.max) || 0;
            const value = Number(data.value) || 0;
            if (info.stage === 'diffusion') {
                if (info.id !== diffusionNode) {
                    diffusionNode = info.id;
                    sawProgress = false;
                }
                sawProgress = true;
                emitStage('diffusion', { value, max: max > 1 ? max : (graphSteps || max) });
                return;
            }
            if (max > 0) emitStage(info.stage, { cls: info.cls });
            return;
        }
        if (type === 'execution_success' || type === 'execution_error' || type === 'execution_interrupted') {
            finish();
        }
    }

    return {
        clientId,
        /**
         * @param {Record<string, any>} graph the API graph being submitted
         * @returns {boolean} false when there is no socket to follow
         */
        start(graph) {
            stages = graphStages(graph);
            graphSteps = samplerSteps(graph);
            const wsUrl = comfyWsUrl(url, clientId);
            if (!wsUrl) return false;
            const factory = open ?? (typeof globalThis.WebSocket === 'function' ? (u) => new globalThis.WebSocket(u) : null);
            if (!factory) return false;
            try {
                socket = factory(wsUrl);
            } catch (error) {
                console.info('[SillyAtelier] no ComfyUI progress socket, keeping the timer line', error);
                return false;
            }
            if (!socket) return false;
            const onMessage = (/** @type {any} */ event) => handle(typeof event === 'string' ? event : event?.data);
            const onOpen = () => {
                live = true;
            };
            const onGone = () => {
                live = false;
            };
            if (typeof socket.addEventListener === 'function') {
                socket.addEventListener('message', onMessage);
                socket.addEventListener('open', onOpen);
                socket.addEventListener('close', onGone);
                socket.addEventListener('error', onGone);
            } else {
                socket.onmessage = onMessage;
                socket.onopen = onOpen;
                socket.onclose = onGone;
                socket.onerror = onGone;
            }
            return true;
        },
        stop: finish,
        /** The line currently implied by ComfyUI, '' when it has said nothing. */
        text() {
            return text;
        },
        get live() {
            return live;
        },
        get promptId() {
            return promptId;
        },
    };
}
