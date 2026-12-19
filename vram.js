/**
 * VRAM handoff between the chat LLM and ComfyUI when both cannot be resident
 * on one GPU at once. `settings().engine` picks one (`resolveEngine()`), and
 * every engine runs the same ComfyUI legs.
 *
 * Tested configurations (the ones the README and the picker claim):
 *   - llama.cpp via llama-swap (`llamaswap`)
 *   - Basalt directly (`basalt`)
 *   - Basalt behind llama-swap (`llamaswap` with a Basalt resident, or
 *     `basalt` pointed at the llama-swap front; auto-discovered)
 * The other engines below (Strata, vLLM, KoboldCpp, a bare llama-server) are
 * potentially compatible but untested for the release — they stay selectable
 * under an "untested" optgroup. A bare llama-server has no unload route, so
 * its handoff is KV-slot-only; that is not the same contract as llama.cpp
 * through llama-swap (which adds /running, /api/models/unload, /upstream).
 *
 * llama-swap (`engine: 'llamaswap'`, `swap_url`):
 *   1. prepare() — called by index.js at the TOP of the image request, before
 *      the writer round that produces the image prompt — saves the chat's KV
 *      slot (POST /slots/0?action=save). The writer completion overwrites slot
 *      0 with the krea2 system prompt and the scene history, so saving after it
 *      (this module's old order) preserved the image prompt and the restore
 *      could never match the next chat turn. Saving first keeps the roleplay
 *      context, which is the only KV worth restoring.
 *   2. llama-swap /running finds the resident LLM; open() checks it is still
 *      the model prepare() saved for (proxy URL when running, /upstream/...
 *      otherwise; model-name %2F-escaped, slash variant as fallback).
 *   3. POST /api/models/unload puts llama-server to sleep.
 *   4. ComfyUI /system_stats is polled until `vram_free` >= MIN_FREE_MB.
 *   5. (the caller runs the image)
 *   6. ComfyUI /free {unload_models, free_memory} drops the checkpoints, then
 *      VRAM is polled again (/free returns immediately, the flags apply after
 *      the job drains).
 *   7. POST /upstream/<llm>/slots/0?action=restore wakes llama-server *and*
 *      puts the KV cache back (restore == wake) — now with the roleplay KV.
 *   8. When the wake had no slot to restore (the resident is not llama-server
 *      — e.g. Basalt behind llama-swap, whose /slots/0 404s), the model is
 *      booted through /upstream/<llm>/health and then *verified*: Basalt
 *      answers /health 200 while its model is still lazy-unloaded (measured
 *      2026-12-16), so "the wake answered" is not "the LLM is back". The
 *      resident's own address is probed for /v1/status, and a loaded:false
 *      Basalt gets the POST /v1/load the Basalt engine path issues on its own.
 *      The load names the model Basalt was actually serving — captured from
 *      its /v1/status while it was still warm — because /running reports the
 *      canonical entry name, and an entry's aliases are separate models in
 *      Basalt's registry: loading the entry name back hot-swaps the wrong
 *      model in (measured 2026-12-16: entry Qwen4-35B-A3B restored over the
 *      chat's RPBizkit). Without that leg the picture's handoff leaves the
 *      VRAM slot empty and the next chat turn pays the full weight load.
 *
 * Basalt (`engine: 'basalt'`, `basalt_url`, optional `basalt_model` /
 * `basalt_key`):
 *   0. The Basalt URL may point at llama-swap instead of Basalt itself (Basalt
 *      wired behind llama-swap listens on its own port, and that port moves
 *      when the wiring changes). openBasalt() probes the configured URL(s)
 *      first; when none answers as Basalt, every llama-swap front in the
 *      settings is asked for /running and each resident model's proxy is
 *      probed for /v1/status — the first Basalt found becomes the handoff
 *      target and the log names it. When nothing answers as Basalt the
 *      degradation says which front answered and what to fix, instead of a
 *      silent "free ComfyUI after the job only".
 *   1. GET /v1/status lists every configured model with its state; the loaded
 *      ones (or the one `basalt_model` names) are the targets. A model already
 *      asleep holds no VRAM and is left alone.
 *   2. POST /v1/unload {"model": id} per target. 409 means a request is still
 *      running or queued: the handoff warns and lets the image share the card
 *      instead of failing the generation.
 *   3. ComfyUI /system_stats is polled until `vram_free` >= MIN_FREE_MB.
 *   4. (the caller runs the image)
 *   5. The same ComfyUI /free leg, then POST /v1/load {"model": id} per target
 *      so the next chat turn finds the model warm again.
 *   Basalt unloads lose the KV cache unless `--conversation-cache-disk-mib`
 *   is on (conversations >= 8192 tokens are then written to disk at exit and
 *   read back on the next prompt); the log says so. Basalt's driver-level
 *   `POST /sleep` / `POST /wake` (Linux only, conversations kept in RAM) is
 *   deliberately not used: those routes carry neither CORS headers nor the
 *   /v1 prefix a browser page can call.
 *
 * Every Basalt call is a browser fetch to another port, so that server needs
 * `--cors-origin <the ST page's origin>`; without it the browser hides the
 * response and every leg degrades to "not reachable" (the log says why).
 *
 * DOM-free and dependency-injected (`request`, `settings`, `status`, `log`)
 * so the exact request sequence is unit-testable in plain Node — see
 * test/vram.test.mjs. index.js only supplies the wiring.
 *
 * Contract of `request(url, {method, body, headers, signal, timeoutMs})`:
 *   -> Promise<{ok: boolean, status: number, data: any, error?: string}>
 *   It must not throw for network or HTTP errors (only a caller abort may
 *   throw), so every leg can decide for itself how loud to be.
 */

/** Free VRAM ComfyUI needs before a job may start, in MB. */
export const MIN_FREE_MB = 1200;
/** Poll interval while waiting for VRAM, in ms. */
export const VRAM_POLL_MS = 700;
/** Hard cap on a single VRAM wait, in ms. */
export const VRAM_TIMEOUT_MS = 45000;

/**
 * Least free VRAM across ComfyUI devices, in MB (0 = unknown).
 * @param {any} stats /system_stats payload
 * @returns {number}
 */
export function vramFreeMb(stats) {
    const devices = Array.isArray(stats?.devices) ? stats.devices : [];
    let min = null;
    for (const device of devices) {
        const free = Number(device?.vram_free);
        if (Number.isFinite(free) && (min === null || free < min)) {
            min = free;
        }
    }
    return min === null ? 0 : min / 1048576;
}

/**
 * Slot file name for a model id. llama-server validates the name with
 * fs_validate_filename, so everything outside [A-Za-z0-9._-] becomes '_'.
 * @param {string} modelId
 * @returns {string}
 */
export function slotFilename(modelId) {
    return String(modelId || '').replace(/[^A-Za-z0-9._-]/g, '_') + '.kvslot';
}

/** The engines this handoff drives. */
export const ENGINE_LLAMASWAP = 'llamaswap';
export const ENGINE_BASALT = 'basalt';
/** PolyStrata / the Strata server: POST /v1/unload, /v1/load. */
export const ENGINE_STRATA = 'strata';
/** vLLM: POST /sleep?level=1 and /wake_up (needs --enable-sleep-mode). */
export const ENGINE_VLLM = 'vllm';
/** KoboldCpp admin mode: /api/admin/reload_config unload_model / initial_model. */
export const ENGINE_KOBOLD = 'koboldcpp';
/** A bare llama-server or ik_llama server: slots only, no unload route. */
export const ENGINE_LLAMASERVER = 'llamaserver';

/** Human labels for the panel and the log. */
export const ENGINE_LABELS = /** @type {Record<string, string>} */ ({
    [ENGINE_LLAMASWAP]: 'llama-swap',
    [ENGINE_BASALT]: 'Basalt',
    [ENGINE_STRATA]: 'Strata / PolyStrata',
    [ENGINE_VLLM]: 'vLLM',
    [ENGINE_KOBOLD]: 'KoboldCpp (admin)',
    [ENGINE_LLAMASERVER]: 'llama-server (direct)',
});

/** How long a Basalt unload may take — it writes conversations to disk first. */
export const BASALT_UNLOAD_TIMEOUT_MS = 60000;
/** How long Basalt's /v1/load may take before the preload is given up on. */
export const BASALT_LOAD_TIMEOUT_MS = 180000;
/** A backend's cold start (Strata, KoboldCpp, vLLM wake) may take minutes. */
export const ENGINE_LOAD_TIMEOUT_MS = 300000;

/** Engine names as typed in the panel, tolerant of how people spell them. */
const ENGINE_ALIASES = {
    'llamaswap': ENGINE_LLAMASWAP,
    'llama-swap': ENGINE_LLAMASWAP,
    'llama.swap': ENGINE_LLAMASWAP,
    'basalt': ENGINE_BASALT,
    'strata': ENGINE_STRATA,
    'polystrata': ENGINE_STRATA,
    'poly-strata': ENGINE_STRATA,
    'vllm': ENGINE_VLLM,
    'v-llm': ENGINE_VLLM,
    'kobold': ENGINE_KOBOLD,
    'koboldcpp': ENGINE_KOBOLD,
    'llamaserver': ENGINE_LLAMASERVER,
    'llama-server': ENGINE_LLAMASERVER,
    'llama.cpp': ENGINE_LLAMASERVER,
    'llamacpp': ENGINE_LLAMASERVER,
    'ik_llama': ENGINE_LLAMASERVER,
    'ik_llamaccp': ENGINE_LLAMASERVER,
    'ik-llama': ENGINE_LLAMASERVER,
};

/**
 * Which engine the current settings ask for. An explicit `engine` wins
 * (aliases included); with none, a Basalt URL beside no llama-swap URL means
 * Basalt, a generic `engine_url` alone means a bare llama-server, and
 * everything else (including old settings that only know `swap_url`) stays
 * llama-swap.
 * @param {any} state settings object
 * @returns {'llamaswap'|'basalt'|'strata'|'vllm'|'koboldcpp'|'llamaserver'}
 */
export function resolveEngine(state) {
    const asked = String(state?.engine || '').trim().toLowerCase();
    if (ENGINE_ALIASES[asked]) {
        return ENGINE_ALIASES[asked];
    }
    const basalt = String(state?.basalt_url || '').trim();
    const swap = String(state?.swap_url || '').trim();
    const url = String(state?.engine_url || '').trim();
    if (url && !swap && !basalt) {
        return ENGINE_LLAMASERVER;
    }
    return basalt && !swap ? ENGINE_BASALT : ENGINE_LLAMASWAP;
}

/**
 * Where the chosen engine lives and how to talk to it. The legacy per-engine
 * fields still win for llama-swap and Basalt, so old settings keep working;
 * the generic trio (`engine_url`, `engine_model`, `engine_key`) serves every
 * other backend.
 * @param {any} state settings object
 * @returns {{engine: string, url: string, model: string, key: string}}
 */
export function engineConfig(state) {
    const engine = resolveEngine(state);
    const trim = (value) => String(value ?? '').trim();
    const url = engine === ENGINE_LLAMASWAP
        ? trim(state?.swap_url)
        : engine === ENGINE_BASALT
            ? (trim(state?.basalt_url) || trim(state?.engine_url))
            : trim(state?.engine_url);
    const model = engine === ENGINE_BASALT
        ? (trim(state?.basalt_model) || trim(state?.engine_model))
        : trim(state?.engine_model);
    const key = engine === ENGINE_BASALT
        ? (trim(state?.basalt_key) || trim(state?.engine_key))
        : trim(state?.engine_key);
    return { engine, url, model, key };
}

/** The browser-side reason a backend may refuse our calls, per engine. */
export function engineCorsHint(engine) {
    switch (engine) {
        case ENGINE_VLLM:
            return 'vLLM must be started with --enable-sleep-mode and --allowed-origins for this page';
        case ENGINE_STRATA:
            return 'PolyStrata needs "cors_origins" for this page (or an API key)';
        case ENGINE_LLAMASERVER:
            return 'llama-server must be started with --cors-origins for this page';
        case ENGINE_KOBOLD:
            return 'KoboldCpp needs --admin --admindir, and --adminpassword sent as the backend key';
        case ENGINE_BASALT:
            return 'Basalt must be started with --cors-origin for this page';
        default:
            return '';
    }
}

/**
 * Strata's /v1/models: the loaded model (and its aliases) first, every other
 * installed model listed as unloaded/loading when switch_on_request is on.
 * @param {any} body /v1/models response
 * @returns {Array<{id: string, state: string}>}
 */
export function strataModels(body) {
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
    return rows
        .map((row) => ({ id: String(row?.id ?? '').trim(), state: String(row?.status?.value ?? '') || (row?.id ? 'loaded' : '') }))
        .filter((row) => row.id);
}

/**
 * Basalt's models as the handoff needs them: id, state and whether the model
 * already holds no VRAM. `/v1/status` carries the router's full list under
 * `models`; a bare single-model status has just `model`/`loaded`/`asleep`.
 * @param {any} status /v1/status body
 * @returns {Array<{id: string, state: string, asleep: boolean}>}
 */
export function basaltModels(status) {
    const rows = Array.isArray(status?.models) ? status.models : [];
    const out = [];
    for (const row of rows) {
        const id = String(row?.id ?? '').trim();
        if (!id) {
            continue;
        }
        out.push({ id, state: String(row?.status?.value ?? ''), asleep: row?.asleep === true });
    }
    if (!out.length && status?.model) {
        out.push({
            id: String(status.model),
            state: status.loaded === true ? 'loaded' : 'unloaded',
            asleep: status.asleep === true,
        });
    }
    return out;
}

/**
 * Whether a reply is Basalt's own /v1/status. llama-swap answers the same path
 * with a plain-text 404 ("404 page not found"), which is what made a stale
 * Basalt URL look like "Basalt not reachable" instead of "wrong service". A
 * JSON body carrying the router's service marker, a models list or a
 * single-model status is Basalt; anything else is not.
 * @param {{ok: boolean, status: number, data: any}|null} reply
 * @returns {boolean}
 */
export function isBasaltStatus(reply) {
    if (!reply || reply.ok !== true || !reply.data || typeof reply.data !== 'object') {
        return false;
    }
    const data = reply.data;
    return data.service === 'basalt' || Array.isArray(data.models) || typeof data.model === 'string';
}

/**
 * The plan open() hands to close(): which engine, where its server is, and
 * what has to be given back (the llama-swap model id + slot file, or the
 * Basalt models that were unloaded).
 * @typedef {object} HandoffPlan
 * @property {string} engine
 * @property {string} comfy
 * @property {boolean} [closed]
 * @property {string} [swap]
 * @property {string} [proxy]    the resident model's own address while it runs
 *                               (llama-swap /running); the wake-verification
 *                               leg probes it directly when present
 * @property {string} [basaltModel] the model name Basalt itself reported while
 *                               it was still warm (its /v1/status "model"
 *                               field). /running reports the canonical entry
 *                               name, and an entry's aliases are separate
 *                               models in Basalt's registry, so the wake leg
 *                               loads this name back instead of the entry name
 * @property {string} [url]      generic engine base URL (strata/vllm/kobold/llamaserver)
 * @property {string} [key]      bearer key for that engine, if one is set
 * @property {string} [llm]
 * @property {string} [filename]
 * @property {boolean} [saved]
 * @property {string} [basalt]
 * @property {string[]} [models]
 */

/**
 * @param {object} deps
 * @param {(url: string, opts?: object) => Promise<{ok: boolean, status: number, data: any, error?: string}>} deps.request
 * @param {() => any} deps.settings current settings object
 * @param {(text: string, phase?: string) => void} [deps.status] floating status line
 * @param {(...args: any[]) => void} [deps.log]
 * @param {(...args: any[]) => void} [deps.warn]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {() => number} [deps.now]
 */
export function createVramHandoff({
    request,
    settings,
    status = () => {},
    log = () => {},
    warn = () => {},
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
} = {}) {
    if (typeof request !== 'function') {
        throw new Error('createVramHandoff: request() is required');
    }
    if (typeof settings !== 'function') {
        throw new Error('createVramHandoff: settings() is required');
    }

    // Serialises close() behind the next open(): a new handoff must never
    // start while the previous one is still freeing VRAM or waking the LLM.
    let pendingClose = Promise.resolve();

    /**
     * Poll ComfyUI /system_stats until MIN_FREE_MB are free.
     * @param {string} comfy ComfyUI base URL
     * @param {AbortSignal|null} signal caller abort signal
     * @returns {Promise<{ok: boolean, reason?: string, freeMb?: number}>}
     */
    async function waitForFreeVram(comfy, signal) {
        const started = now();
        let lastFree = 0;
        let misses = 0;
        while (now() - started < VRAM_TIMEOUT_MS) {
            if (signal?.aborted) {
                throw new DOMException('Generation aborted during VRAM wait.', 'AbortError');
            }
            const stats = await request(`${comfy}/system_stats`, { method: 'GET', signal, timeoutMs: 4000 });
            if (!stats.ok) {
                if ((misses += 1) >= 4) {
                    log('ComfyUI /system_stats unreachable — not waiting for VRAM.');
                    return { ok: false, reason: 'unreachable' };
                }
            }
            else {
                misses = 0;
                lastFree = vramFreeMb(stats.data);
                if (lastFree >= MIN_FREE_MB) {
                    return { ok: true, freeMb: lastFree };
                }
            }
            await sleep(VRAM_POLL_MS);
        }
        return { ok: false, reason: 'timeout', freeMb: lastFree };
    }

    /**
     * Authorization for Basalt when the panel has a key.
     * @param {any} state settings
     * @returns {Record<string, string>}
     */
    function basaltHeaders(state) {
        const key = String(state.basalt_key || '').trim();
        return key ? { Authorization: `Bearer ${key}` } : {};
    }

    /**
     * The hint to append when a Basalt call looks like a browser-side refusal
     * rather than a server-side error: no response at all (CORS hides it) or a
     * 403 from the origin check.
     * @param {{ok: boolean, status: number, data: any, error?: string}|null} reply
     * @returns {string}
     */
    function basaltHint(reply) {
        return reply && (reply.status === 0 || reply.status === 403 || reply.status === 405)
            ? ' (Basalt must be started with --cors-origin naming this page\'s origin, or the request must go through the SillyAtelier relay plugin)'
            : '';
    }

    /**
     * Phase 1 for Basalt: /v1/status -> unload every loaded model -> wait for
     * ComfyUI headroom. Returns a plan even when nothing was loaded, because
     * the ComfyUI /free leg of close() must run regardless.
     * @param {any} state settings
     * @param {AbortSignal|null} signal
     */
    async function openBasalt(state, signal) {
        const comfy = String(state.url || '').trim();
        const headers = basaltHeaders(state);
        const trimUrl = (value) => String(value ?? '').trim();
        // Where Basalt might live: the configured URL(s) first, then any
        // llama-swap front that can name its resident models' real addresses.
        const direct = [];
        for (const value of [state.basalt_url, state.engine_url]) {
            const url = trimUrl(value);
            if (url && !direct.includes(url)) {
                direct.push(url);
            }
        }
        const fronts = [];
        for (const value of [state.swap_url, state.basalt_url, state.engine_url]) {
            const url = trimUrl(value);
            if (url && !fronts.includes(url)) {
                fronts.push(url);
            }
        }
        if (!direct.length && !fronts.length) {
            return null;
        }

        let basalt = '';
        let statusReply = null;
        let swapFront = '';
        for (const candidate of direct) {
            const reply = await request(`${candidate}/v1/status`, { method: 'GET', headers, signal, timeoutMs: 5000 });
            statusReply = reply;
            if (isBasaltStatus(reply)) {
                basalt = candidate;
                break;
            }
        }
        if (!basalt) {
            // The configured URL does not answer as Basalt. Basalt may sit
            // behind a llama-swap front: /running names every resident model's
            // real proxy, and that proxy is Basalt's own API. This discovery
            // exists for the drift measured on 2026-12-16: Basalt moved to its
            // own port under llama-swap, the panel kept the old one, every
            // /v1/status probe hit llama-swap's plain-text 404, and every image
            // rendered with the LLM resident because the handoff quietly gave
            // up ("freeing ComfyUI after the job only") without ever asking
            // Basalt to unload.
            for (const front of fronts) {
                const running = await request(`${front}/running`, { method: 'GET', signal, timeoutMs: 5000 });
                if (!running.ok) {
                    continue;
                }
                swapFront = front;
                const rows = Array.isArray(running.data?.running) ? running.data.running : [];
                for (const row of rows) {
                    const proxy = String(row?.proxy ?? '').trim();
                    if (!proxy || proxy === basalt) {
                        continue;
                    }
                    const probe = await request(`${proxy}/v1/status`, { method: 'GET', headers, signal, timeoutMs: 5000 });
                    if (isBasaltStatus(probe)) {
                        log(`Basalt discovered at ${proxy} behind llama-swap ${front} — the configured Basalt URL does not answer as Basalt; the handoff uses ${proxy}.`);
                        basalt = proxy;
                        statusReply = probe;
                        break;
                    }
                }
                if (basalt) {
                    break;
                }
            }
        }

        /** @type {HandoffPlan} */
        const base = { engine: ENGINE_BASALT, basalt: basalt || trimUrl(state.basalt_url) || trimUrl(state.engine_url), comfy, models: /** @type {string[]} */ ([]), closed: false };
        if (!basalt) {
            // Nothing answered as Basalt. Name what DID answer, so a wrong
            // port is obvious instead of a silent degradation.
            if (swapFront) {
                warn(`${swapFront} answers as llama-swap but none of its resident models is Basalt — send a chat message so Basalt loads, or point the Basalt URL at Basalt's own port. Freeing ComfyUI after the job only.`);
            }
            else {
                log(`Basalt not reachable at ${base.basalt}${statusReply?.status ? ` (HTTP ${statusReply.status})` : ''} — freeing ComfyUI after the job only.`);
                if (basaltHint(statusReply)) {
                    warn(`Basalt refused the browser call${basaltHint(statusReply)}.`);
                }
            }
            return base;
        }

        const wanted = String(state.basalt_model || '').trim();
        const rows = basaltModels(statusReply.data).filter((row) => !wanted || row.id === wanted);
        const asleep = rows.filter((row) => row.asleep);
        const targets = rows.filter((row) => !row.asleep && row.state === 'loaded');
        if (!targets.length) {
            if (asleep.length) {
                log(`Basalt ${asleep.map((row) => row.id).join(', ')} is asleep — it holds no VRAM; ComfyUI is freed after the job.`);
            }
            else {
                log('Basalt holds no loaded model — VRAM is already free; ComfyUI is freed after the job.');
            }
            return base;
        }

        const handoff = { ...base, models: /** @type {string[]} */ ([]) };
        try {
            status('Image: unloading the Basalt LLM, waiting for VRAM…', 'busy');
            for (const target of targets) {
                const unloaded = await request(`${basalt}/v1/unload`, {
                    method: 'POST',
                    body: { model: target.id },
                    headers,
                    signal,
                    timeoutMs: BASALT_UNLOAD_TIMEOUT_MS,
                });
                if (unloaded.ok) {
                    handoff.models.push(target.id);
                    log(`Basalt unloaded ${target.id} — the conversation re-prefills unless --conversation-cache-disk-mib holds it.`);
                }
                else if (unloaded.status === 409) {
                    warn(`Basalt kept ${target.id}: a request is running or queued — the image may have to fight it for VRAM.`);
                }
                else {
                    warn(`Basalt unload of ${target.id} failed (HTTP ${unloaded.status || unloaded.error || 'network'})${basaltHint(unloaded)} — the image may have to fight it for VRAM.`);
                }
            }

            if (!handoff.models.length) {
                return handoff;
            }
            if (comfy) {
                const free = await waitForFreeVram(comfy, signal);
                if (!free.ok) {
                    warn(`ComfyUI never reported ${MIN_FREE_MB}+ MB free VRAM (${free.reason}) — offload-on-load will absorb any overlap.`);
                }
            }
        }
        catch (error) {
            // Aborted mid-unload/wait: load the model back before propagating.
            await close(handoff);
            throw error;
        }

        return handoff;
    }

    /**
     * Save the resident llama-server's KV slot. The proxy URL from /running is
     * the first choice (it is valid while the model is up); /upstream/<id> is
     * the fallback. Shared by prepare() and by open()'s unprepared fallback.
     * @param {string} swap llama-swap base URL
     * @param {any} resident one row from /running
     * @param {AbortSignal|null} signal
     * @returns {Promise<{llm: string, filename: string, saved: boolean, tokens: number, bytes: number, ms: number, reply: any, basaltModel?: string}>}
     */
    async function saveSlot(swap, resident, signal) {
        const llm = String(resident.model);
        const filename = slotFilename(llm);
        const proxy = String(resident.proxy || '');
        const targets = proxy
            ? [`${proxy}/slots/0?action=save`, `${swap}/upstream/${encodeURIComponent(llm)}/slots/0?action=save`]
            : [`${swap}/upstream/${encodeURIComponent(llm)}/slots/0?action=save`];
        let reply = null;
        for (const target of targets) {
            reply = await request(target, { method: 'POST', body: { filename }, signal, timeoutMs: 10000 });
            if (reply.ok) {
                break;
            }
        }
        const out = {
            llm,
            filename,
            reply,
            saved: (Number(reply?.data?.n_saved) || 0) > 0,
            tokens: Number(reply?.data?.n_saved) || 0,
            bytes: Number(reply?.data?.n_written) || 0,
            ms: Number(reply?.data?.timings?.save_ms) || 0,
        };
        if (out.saved) {
            log(`KV slot saved: ${out.tokens} tokens, ${(out.bytes / 1048576).toFixed(1)} MB, ${out.ms} ms -> ${filename}`);
        }
        else if (reply && (reply.status === 501 || reply.status === 400)) {
            // llama-server answers 501 when it was started without --slot-save-path.
            warn(`slot save unsupported (HTTP ${reply.status}) — that llama-server entry needs --slot-save-path; the next turn will re-prefill.`);
        }
        else if (reply && reply.status === 404) {
            // A Basalt resident behind llama-swap has no llama-server slot
            // routes at all. Name that, and name what actually keeps the
            // conversation across the handoff, instead of blaming a phantom
            // --slot-save-path the entry was never supposed to carry.
            const probeTarget = String(resident.proxy || '').trim() || `${swap}/upstream/${encodeURIComponent(llm)}`;
            const probe = await request(`${probeTarget}/v1/status`, { method: 'GET', signal, timeoutMs: 5000 });
            const data = probe.data;
            if (probe.ok && data && typeof data === 'object' && (data.service === 'basalt' || Array.isArray(data.models))) {
                // Basalt's status names the model it is actually serving.
                // /running only reports the canonical entry name, and an
                // entry's aliases are separate models in Basalt's registry —
                // restoring the entry name hot-swaps the wrong model in.
                // Capture the served name for the wake leg to load back.
                const served = typeof data.model === 'string' ? data.model.trim() : '';
                if (served) {
                    out.basaltModel = served;
                }
                log(`The resident is Basalt${served ? ` (serving ${served})` : ''}, which has no llama-server slot routes — nothing to save; --conversation-cache-disk-mib holds the conversation across the handoff instead.`);
            }
            else {
                warn(`slot save failed (HTTP 404) — the next turn will re-prefill.`);
            }
        }
        else if (reply) {
            warn(`slot save failed (HTTP ${reply.status || reply.error || 'network'}) — the next turn will re-prefill.`);
        }
        return out;
    }

    /**
     * Authorization for the generic backends when a key is set.
     * @param {{key?: string}} config
     * @returns {Record<string, string>}
     */
    function engineAuth(config) {
        const key = String(config.key || '').trim();
        return key ? { Authorization: `Bearer ${key}` } : {};
    }

    /**
     * One HTTP call to a generic backend.
     * @param {{engine: string, url: string, model: string, key: string}} config
     * @param {string} path
     * @param {{method?: string, body?: any, signal?: AbortSignal|null, timeoutMs?: number}} [options]
     */
    function engineCall(config, path, { method = 'GET', body = null, signal = null, timeoutMs = 8000 } = {}) {
        return request(`${config.url}${path}`, { method, body, headers: engineAuth(config), signal, timeoutMs });
    }

    /**
     * Log a generic backend that cannot be reached, with its browser/CORS hint.
     * @param {{engine: string, url: string}} config
     * @param {{ok: boolean, status: number, data: any, error?: string}|null} reply
     */
    function engineUnreachable(config, reply) {
        const label = ENGINE_LABELS[config.engine] || config.engine;
        log(`${label} not reachable at ${config.url}${reply?.status ? ` (HTTP ${reply.status})` : ''} — freeing ComfyUI after the job only.`);
        if (reply && (reply.status === 0 || reply.status === 403 || reply.status === 405)) {
            const hint = engineCorsHint(config.engine);
            warn(`${label} refused the browser call${hint ? `: ${hint}` : ''}.`);
        }
    }

    /**
     * Wait for ComfyUI headroom after an offload, with the usual warning.
     * @param {string} comfy
     * @param {AbortSignal|null} signal
     */
    async function waitForComfy(comfy, signal) {
        if (!comfy) {
            return;
        }
        const free = await waitForFreeVram(comfy, signal);
        if (!free.ok) {
            warn(`ComfyUI never reported ${MIN_FREE_MB}+ MB free VRAM (${free.reason}) — offload-on-load will absorb any overlap.`);
        }
    }

    /**
     * Phase 0 for the generic backends that let the *browser* keep the chat:
     * a bare llama-server/ik_llama slot file, or KoboldCpp's admin KV slot.
     * Strata's /slots and vLLM's KV are not usable from a page (Strata reserves
     * /slots for no-Origin clients; vLLM's sleep discards KV), so those return
     * null and the log says the conversation will re-prefill.
     * @param {{engine: string, url: string, model: string, key: string}} config
     * @param {AbortSignal|null} signal
     */
    async function prepareGeneric(config, signal) {
        if (config.engine === ENGINE_LLAMASERVER) {
            const health = await engineCall(config, '/health', { signal, timeoutMs: 4000 });
            if (!health.ok) {
                log(`llama-server not reachable at ${config.url} — no KV saved before the image prompt.`);
                return null;
            }
            const props = await engineCall(config, '/props', { signal, timeoutMs: 4000 });
            const model = String(config.model || props?.data?.model_alias || props?.data?.model_path || 'llamaserver');
            const filename = slotFilename(model);
            status('Image: saving the roleplay context…', 'busy');
            const save = await engineCall(config, '/slots/0?action=save', { method: 'POST', body: { filename }, signal, timeoutMs: 15000 });
            const tokens = Number(save?.data?.n_saved) || 0;
            if (save.ok && tokens > 0) {
                log(`KV slot saved: ${tokens} tokens -> ${filename} (restored after the picture; the model itself never unloads).`);
                return { engine: config.engine, llm: model, filename, saved: true };
            }
            if (save.status === 501 || save.status === 400) {
                warn(`slot save unsupported (HTTP ${save.status}) — start llama-server with --slot-save-path to keep the chat across an image.`);
            }
            else if (save.status) {
                warn(`slot save failed (HTTP ${save.status}) — the next turn re-prefills.`);
            }
            return null;
        }
        if (config.engine === ENGINE_KOBOLD) {
            const save = await engineCall(config, '/api/admin/save_state', { method: 'POST', body: { slot: 0 }, signal, timeoutMs: 60000 });
            if (save.ok) {
                log('KoboldCpp KV state saved to admin slot 0 (restored after the picture).');
                return { engine: config.engine, llm: config.model || 'kobold', filename: 'slot:0', saved: true };
            }
            warn(`KoboldCpp could not save its KV state (HTTP ${save.status || save.error || 'network'}) — it needs --admin --admindir and --adminpassword as the backend key; the next turn re-prefills.`);
            return null;
        }
        return null;
    }

    /**
     * Phase 1 for the generic backends: ask the engine to give the card back,
     * then wait for ComfyUI headroom. Each backend's own policy:
     *
     *   strata      POST /v1/unload {"model": id}  (ends the engine process)
     *   vllm        POST /sleep?level=1            (weights -> host RAM, KV lost)
     *   koboldcpp   POST /api/admin/reload_config {"filename":"unload_model"}
     *   llamaserver no route: the weights stay; only the KV slot is handled.
     *
     * A plan is returned even when nothing was offloaded, because close() must
     * still free ComfyUI afterwards.
     * @param {{engine: string, url: string, model: string, key: string}} config
     * @param {AbortSignal|null} signal
     * @param {{llm?: string, filename?: string, saved?: boolean}|null} prepared
     */
    async function openGeneric(config, signal, prepared) {
        const comfy = String(settings().url || '').trim();
        /** @type {HandoffPlan} */
        const base = { engine: config.engine, url: config.url, key: config.key, comfy, llm: '', filename: '', saved: false, closed: false, models: [] };
        // The KV half saved before the prompt belongs to whichever backend
        // offered one (llama-server slot file, KoboldCpp admin slot); carry it
        // into the plan so close() restores it.
        if (prepared?.saved) {
            base.llm = String(prepared.llm || '');
            base.filename = String(prepared.filename || '');
            base.saved = true;
        }

        if (config.engine === ENGINE_LLAMASERVER) {
            // No unload route exists in llama-server/ik_llama: the weights stay
            // in VRAM. The KV slot saved in prepare() is still worth restoring
            // after the job, because the writer round overwrote slot 0.
            log('llama-server has no unload route — its VRAM cannot be handed over; wrap it in llama-swap for a real handoff. ComfyUI is still freed after the job.');
            return base;
        }

        if (config.engine === ENGINE_VLLM) {
            const sleeping = await engineCall(config, '/is_sleeping', { signal, timeoutMs: 5000 });
            if (!sleeping.ok) {
                warn(`vLLM does not answer /is_sleeping (HTTP ${sleeping.status || sleeping.error || 'network'}) — start it with --enable-sleep-mode; VRAM is not freed.`);
                return base;
            }
            if (sleeping.data?.is_sleeping === true) {
                log('vLLM is already asleep — no VRAM held; ComfyUI is freed after the job.');
                return base;
            }
            try {
                status('Image: putting the vLLM model to sleep…', 'busy');
                const slept = await engineCall(config, '/sleep?level=1', { method: 'POST', body: {}, signal, timeoutMs: 180000 });
                if (slept.ok) {
                    base.models.push('vllm');
                    log('vLLM asleep (weights in host RAM, KV discarded) — the next chat turn wakes it.');
                }
                else {
                    const hint = slept.status === 0 || slept.status === 403 ? `: ${engineCorsHint(config.engine)}` : '';
                    warn(`vLLM refused to sleep (HTTP ${slept.status || slept.error || 'network'})${hint} — the image may have to fight it for VRAM.`);
                }
                if (base.models.length) {
                    await waitForComfy(comfy, signal);
                }
            }
            catch (error) {
                await close(base);
                throw error;
            }
            return base;
        }

        if (config.engine === ENGINE_KOBOLD) {
            const model = await engineCall(config, '/api/v1/model', { signal, timeoutMs: 5000 });
            if (!model.ok) {
                engineUnreachable(config, model);
                return base;
            }
            try {
                status('Image: unloading the KoboldCpp model, waiting for VRAM…', 'busy');
                const unloaded = await engineCall(config, '/api/admin/reload_config', { method: 'POST', body: { filename: 'unload_model' }, signal, timeoutMs: 120000 });
                if (unloaded.ok) {
                    base.models.push('kobold');
                    log('KoboldCpp unloaded its model (admin reload_config unload_model).');
                }
                else if (unloaded.status === 401 || unloaded.status === 403) {
                    warn('KoboldCpp refused the unload: start it with --admin --admindir and send --adminpassword as the backend key.');
                }
                else {
                    warn(`KoboldCpp unload failed (HTTP ${unloaded.status || unloaded.error || 'network'}) — the image may have to fight it for VRAM.`);
                }
                if (base.models.length) {
                    await waitForComfy(comfy, signal);
                }
            }
            catch (error) {
                await close(base);
                throw error;
            }
            return base;
        }

        if (config.engine === ENGINE_STRATA) {
            const models = await engineCall(config, '/v1/models', { signal, timeoutMs: 6000 });
            if (!models.ok) {
                engineUnreachable(config, models);
                return base;
            }
            const loaded = strataModels(models.data).filter((row) => row.state === 'loaded' || row.state === '');
            const targets = config.model ? loaded.filter((row) => row.id === config.model) : loaded;
            if (!targets.length) {
                log(`Strata holds no loaded model${config.model ? ` named "${config.model}"` : ''} — VRAM is already free; ComfyUI is freed after the job.`);
                return base;
            }
            try {
                status('Image: unloading Strata, waiting for VRAM…', 'busy');
                for (const target of targets) {
                    const unloaded = await engineCall(config, '/v1/unload', { method: 'POST', body: { model: target.id }, signal, timeoutMs: 60000 });
                    if (unloaded.ok) {
                        base.models.push(target.id);
                        log(`Strata unloaded ${target.id} — unloading ends its engine process, so the conversation re-prefills after the picture.`);
                    }
                    else if (unloaded.status === 409) {
                        warn(`Strata kept ${target.id}: a request is running or queued — the image may have to fight it for VRAM.`);
                    }
                    else {
                        const hint = unloaded.status === 401 || unloaded.status === 403 ? ' — the backend key is missing or wrong' : '';
                        warn(`Strata unload of ${target.id} failed (HTTP ${unloaded.status || unloaded.error || 'network'})${hint} — the image may have to fight it for VRAM.`);
                    }
                }
                if (base.models.length) {
                    await waitForComfy(comfy, signal);
                }
            }
            catch (error) {
                await close(base);
                throw error;
            }
            return base;
        }

        return base;
    }

    /**
     * Phase 2 for the generic backends: give the engine its VRAM back.
     *
     *   strata      POST /v1/load {"model": id} per unloaded model
     *   vllm        POST /wake_up
     *   koboldcpp   POST /api/admin/reload_config {"filename":"initial_model"},
     *               then /api/admin/load_state {"slot":0} when it was saved
     *   llamaserver POST /slots/0?action=restore (the model never left)
     * @param {HandoffPlan} handoff
     */
    async function restoreGeneric(handoff) {
        /** @type {{engine: string, url: string, model: string, key: string}} */
        const config = {
            engine: handoff.engine,
            url: String(handoff.url || ''),
            key: String(handoff.key || ''),
            model: String(handoff.models?.[0] || ''),
        };
        if (!config.url) {
            return;
        }
        const hint = engineCorsHint(handoff.engine);

        if (handoff.engine === ENGINE_LLAMASERVER) {
            if (!handoff.filename || !handoff.saved) {
                return;
            }
            const restored = await request(`${handoff.url}/slots/0?action=restore`, {
                method: 'POST', body: { filename: handoff.filename }, headers: engineAuth(config), timeoutMs: 20000,
            });
            const tokens = Number(restored.data?.n_restored) || 0;
            if (restored.ok && tokens > 0) {
                log(`KV slot restored: ${tokens} tokens — the model never left VRAM, the chat is back in slot 0.`);
                status(`LLM ready — ${tokens} tokens restored.`, 'done');
            }
            else {
                warn('slot restore failed — the next turn re-prefills.');
                status('LLM ready, cache not restored.', 'done');
            }
            return;
        }

        if (handoff.engine === ENGINE_VLLM) {
            if (!handoff.models?.length) {
                return;
            }
            status('Handoff: waking the vLLM model…', 'busy');
            const woke = await engineCall(config, '/wake_up', { method: 'POST', body: {}, timeoutMs: ENGINE_LOAD_TIMEOUT_MS });
            if (woke.ok) {
                log('vLLM awake (weights restored from host RAM; sleep discards KV, so the conversation re-prefills).');
                status('LLM ready — vLLM awake.', 'done');
            }
            else {
                const why = woke.status === 0 || woke.status === 403 ? `: ${hint}` : '';
                warn(`vLLM could not wake (HTTP ${woke.status || woke.error || 'network'})${why} — it wakes on the next request if the engine is still alive.`);
            }
            return;
        }

        if (handoff.engine === ENGINE_KOBOLD) {
            if (!handoff.models?.length) {
                return;
            }
            status('Handoff: loading the KoboldCpp model…', 'busy');
            const reload = await engineCall(config, '/api/admin/reload_config', { method: 'POST', body: { filename: 'initial_model' }, timeoutMs: ENGINE_LOAD_TIMEOUT_MS });
            if (reload.ok) {
                log('KoboldCpp reloaded its initial model (the config it was started with).');
            }
            else {
                warn(`KoboldCpp could not reload (HTTP ${reload.status || reload.error || 'network'}) — with router mode the next request loads a model.`);
            }
            if (handoff.saved) {
                const state = await engineCall(config, '/api/admin/load_state', { method: 'POST', body: { slot: 0 }, timeoutMs: 60000 });
                if (state.ok) {
                    log('KoboldCpp KV state restored from admin slot 0.');
                }
                else {
                    warn('KoboldCpp KV state restore failed — the next turn re-prefills.');
                }
            }
            status('LLM ready — KoboldCpp reloaded.', 'done');
            return;
        }

        if (handoff.engine === ENGINE_STRATA) {
            if (!handoff.models?.length) {
                return;
            }
            status('Handoff: loading Strata…', 'busy');
            for (const id of handoff.models) {
                const load = await engineCall(config, '/v1/load', { method: 'POST', body: { model: id }, timeoutMs: ENGINE_LOAD_TIMEOUT_MS });
                if (load.ok) {
                    log(`Strata loaded ${id} — warm in VRAM; its conversation re-prefills.`);
                }
                else {
                    warn(`Strata could not load ${id} (HTTP ${load.status || load.error || 'network'}) — the next request loads it.`);
                }
            }
            status('LLM ready — Strata loaded.', 'done');
        }
    }

    /**
     * Save the chat's KV slot BEFORE the image prompt is written.
     *
     * The writer round is an ordinary completion: it prefills the krea2 system
     * prompt and the scene history into slot 0 and the roleplay KV is gone.
     * Saving after that round — the order this module used before — preserved
     * the image-prompt conversation, which no chat turn can ever match again,
     * so the restore after the picture bought nothing and the next turn
     * re-prefilled the whole roleplay context anyway. Saving here keeps the
     * post-turn roleplay state, which is exactly what the next request
     * prefix-matches.
     *
     * Basalt has no slot routes: null. Its unload loses the KV unless
     * `--conversation-cache-disk-mib` wrote the roleplay conversation to disk
     * when the writer round evicted it.
     * @param {AbortSignal|null} signal
     * @returns {Promise<{engine: string, llm: string, filename: string, saved: boolean, basaltModel?: string}|null>}
     */
    async function prepare(signal) {
        // A previous image's deferred close may still be freeing ComfyUI and
        // restoring the model; saving into a half-restored server would store a
        // slot nobody can use. Same rule as open().
        await pendingClose;
        const state = settings();
        const config = engineConfig(state);
        if (config.engine === ENGINE_BASALT) {
            return null;
        }
        if (config.engine !== ENGINE_LLAMASWAP) {
            if (!config.url) {
                return null;
            }
            return prepareGeneric(config, signal);
        }
        const swap = config.url;
        if (!swap) {
            return null;
        }
        const running = await request(`${swap}/running`, { method: 'GET', signal, timeoutMs: 5000 });
        if (!running.ok) {
            log(`llama-swap not reachable at ${swap}${running.status ? ` (HTTP ${running.status})` : ''} — no KV saved before the image prompt.`);
            return null;
        }
        /** @type {any[]} */
        const models = Array.isArray(running.data?.running) ? running.data.running : [];
        const resident = models.find((model) => model && model.model);
        if (!resident) {
            log('llama-swap has no resident model — nothing to save before the image prompt.');
            return null;
        }
        status('Image: saving the roleplay context…', 'busy');
        const save = await saveSlot(swap, resident, signal);
        const out = { engine: ENGINE_LLAMASWAP, llm: save.llm, filename: save.filename, saved: save.saved };
        if (save.basaltModel) {
            out.basaltModel = save.basaltModel;
        }
        return out;
    }

    /**
     * Phase 1: LLM unload -> wait for ComfyUI headroom.
     *
     * `prepared` is what prepare() saved at the top of the image request. When
     * it names the model llama-swap is still serving, its slot is what close()
     * restores and nothing is saved here. Without it (a caller that did not
     * prepare) the slot is saved now, after the image prompt — honest, but the
     * resulting file rarely matches the next chat turn, so every real path
     * calls prepare() first.
     *
     * Returns a handoff plan even when no LLM is resident: the ComfyUI /free
     * leg of close() must run regardless, otherwise ComfyUI keeps its
     * checkpoints (~14 GB for the Krea2 stack) and the next chat turn cannot
     * load the LLM. Returns null only when the handoff is switched off
     * (empty llama-swap URL).
     * @param {AbortSignal|null} signal generation abort signal
     * @param {{llm?: string, filename?: string, saved?: boolean, basaltModel?: string}|null} [prepared]
     */
    async function open(signal, prepared = null) {
        await pendingClose;
        const state = settings();
        const config = engineConfig(state);
        if (config.engine !== ENGINE_LLAMASWAP && !config.url) {
            warn(`${ENGINE_LABELS[config.engine] || config.engine} is selected but its backend URL is empty — the VRAM handoff is off.`);
            return null;
        }
        if (config.engine === ENGINE_BASALT) {
            return openBasalt(state, signal);
        }
        if (config.engine !== ENGINE_LLAMASWAP) {
            return openGeneric(config, signal, prepared);
        }
        const swap = config.url;
        if (!swap) {
            return null;
        }
        const comfy = String(state.url || '').trim();
        /** @type {HandoffPlan} */
        const base = { engine: ENGINE_LLAMASWAP, swap, comfy, llm: '', filename: '', saved: false, closed: false };

        const running = await request(`${swap}/running`, { method: 'GET', signal, timeoutMs: 5000 });
        if (!running.ok) {
            log(`llama-swap not reachable at ${swap}${running.status ? ` (HTTP ${running.status})` : ''} — freeing ComfyUI after the job only.`);
            return base;
        }
        const models = Array.isArray(running.data?.running) ? running.data.running : [];
        const resident = models.find((model) => model && model.model);
        if (!resident) {
            // llama-swap is asleep: nothing to save, nothing to unload, but
            // ComfyUI still has to be freed after the picture.
            log('llama-swap has no resident model — VRAM is already free; ComfyUI is freed after the job.');
            return base;
        }

        const llm = String(resident.model);
        let filename = '';
        let saved = false;
        let basaltModel = '';
        if (prepared) {
            if (prepared.llm === llm) {
                filename = prepared.saved === true ? String(prepared.filename || '') : '';
                saved = filename !== '';
                basaltModel = String(prepared.basaltModel || '').trim();
                if (saved) {
                    log(`KV slot from before the image prompt kept for the restore (${filename}).`);
                }
                else {
                    warn('the slot saved before the image prompt captured no tokens — the LLM will start cold after the image.');
                }
            }
            else {
                warn(`llama-swap now serves ${llm}, not ${prepared.llm} — the slot saved before the image prompt cannot be restored; the next turn re-prefills.`);
            }
        }
        else {
            status('Image: saving LLM context to disk…', 'busy');
            const save = await saveSlot(swap, resident, signal);
            filename = save.filename;
            saved = save.saved;
            basaltModel = String(save.basaltModel || '').trim();
        }
        const handoff = { ...base, llm, filename, saved, proxy: String(resident.proxy || '').trim() };
        if (basaltModel) {
            handoff.basaltModel = basaltModel;
        }

        try {
            status('Image: unloading LLM, waiting for VRAM…', 'busy');
            const unloaded = await request(`${swap}/api/models/unload`, { method: 'POST', body: {}, signal, timeoutMs: 10000 });
            if (unloaded.ok) {
                const names = (Array.isArray(unloaded.data?.unloaded) ? unloaded.data.unloaded : [])
                    .map((model) => `${model?.proxy ?? '?'} ${model?.model ?? '?'} exit ${model?.exit_code ?? '?'} after ${model?.elapsed ?? '?'}s`);
                if (names.length) {
                    log('llama-swap unloaded: ' + names.join(', '));
                }
            }
            else {
                warn(`llama-swap unload failed (HTTP ${unloaded.status || unloaded.error || 'network'}) — the image may have to fight the LLM for VRAM.`);
            }

            if (comfy) {
                const free = await waitForFreeVram(comfy, signal);
                if (!free.ok) {
                    warn(`ComfyUI never reported ${MIN_FREE_MB}+ MB free VRAM (${free.reason}) — offload-on-load will absorb any overlap.`);
                }
            }
        }
        catch (error) {
            // Aborted mid-unload/wait: wake the LLM back up before propagating.
            await close(handoff);
            throw error;
        }

        return handoff;
    }

    /**
     * Phase 2 for Basalt: load every model open() unloaded, so the next chat
     * turn finds it warm. Its own timeouts (never the caller's abort signal),
     * like the llama-swap restore leg.
     * @param {HandoffPlan} handoff
     */
    async function wakeBasalt(handoff) {
        const { basalt, models } = handoff;
        if (!basalt || !Array.isArray(models) || !models.length) {
            return;
        }
        const headers = basaltHeaders(settings());
        status('Handoff: loading the Basalt LLM…', 'busy');
        let loaded = 0;
        for (const id of models) {
            const reply = await request(`${basalt}/v1/load`, {
                method: 'POST',
                body: { model: id },
                headers,
                timeoutMs: BASALT_LOAD_TIMEOUT_MS,
            });
            if (reply.ok) {
                loaded += 1;
                log(`Basalt loaded ${id} — warm in VRAM; the conversation re-prefills unless the disk tier held it.`);
            }
            else {
                warn(`Basalt could not load ${id} (HTTP ${reply.status || reply.error || 'network'})${basaltHint(reply)} — it loads on the next chat request.`);
            }
        }
        if (loaded) {
            status('LLM ready — Basalt loaded.', 'done');
        }
        else {
            status('LLM asleep — the next chat turn loads it.', 'done');
        }
    }

    /**
     * Boot llama-swap's model without a saved slot. (There is no
     * POST /api/models/load: v270 exposes api/models/unload[/:id]|pause|resume
     * only. Any /upstream/<id>/... request starts the model, so /health is the
     * cheapest real wake.)
     * @param {string} swap llama-swap base URL
     * @param {string} llm model id
     * @param {string} why short reason for the log
     */
    async function wakeWithoutSlot(swap, llm, why) {
        const woke = await request(`${swap}/upstream/${encodeURIComponent(llm)}/health`, { method: 'GET', timeoutMs: 20000 });
        if (woke.ok) {
            warn(`slot restore unavailable (${why}) — ${llm} was started without the saved cache; the next turn re-prefills.`);
            status('LLM awake (cold cache).', 'done');
        }
        else {
            warn(`could not wake ${llm} (HTTP ${woke.status || woke.error || 'network'}); llama-swap cold-loads it on the next chat request.`);
            status('LLM asleep — the next chat turn cold-loads it.', 'done');
        }
    }

    /**
     * Verify that the llama-swap wake leg actually put the model back into
     * VRAM. Basalt behind llama-swap answers GET /health 200 while its model
     * is still lazy-unloaded, so a successful boot leg alone can leave the
     * card empty: the process is back, the slot is not. Probe the resident's
     * own address for Basalt status, and when Basalt reports loaded:false,
     * issue the POST /v1/load that the Basalt engine path (wakeBasalt)
     * issues on its own. The load names the model Basalt was actually serving
     * (handoff.basaltModel, captured from Basalt's /v1/status while it was
     * still warm) — /running reports the canonical entry name, and an entry's
     * aliases are separate models in Basalt's registry, so loading the entry
     * name back hot-swaps the wrong model in. A real llama-server does not
     * answer the probe as Basalt and is left exactly as it was.
     * @param {HandoffPlan} handoff plan produced by open()
     */
    async function warmResidentIfBasalt(handoff) {
        const { swap, llm } = handoff;
        const base = String(handoff.proxy || '').trim()
            || (swap && llm ? `${swap}/upstream/${encodeURIComponent(llm)}` : '');
        if (!base || !llm) {
            return;
        }
        // Restore the model Basalt was actually serving, not the swap entry
        // name: /running reports the canonical entry, and the entry's aliases
        // are separate models in Basalt's registry (measured 2026-12-16: an
        // RPBizkit chat was hot-swapped back as Qwen4-35B-A3B).
        const model = String(handoff.basaltModel || '').trim() || llm;
        const probe = await request(`${base}/v1/status`, { method: 'GET', timeoutMs: 5000 });
        const data = probe.data;
        const isBasalt = probe.ok && data && typeof data === 'object'
            && (data.service === 'basalt' || Array.isArray(data.models));
        if (!isBasalt) {
            return;
        }
        if (data.loaded === true) {
            const warm = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model;
            log(`Resident ${warm} is warm in VRAM after the picture.`);
            return;
        }
        status('Handoff: loading the Basalt LLM…', 'busy');
        const loaded = await request(`${base}/v1/load`, {
            method: 'POST',
            body: { model },
            timeoutMs: BASALT_LOAD_TIMEOUT_MS,
        });
        if (loaded.ok) {
            log(`Basalt loaded ${model}${model !== llm ? ` (llama-swap entry: ${llm})` : ''} — the handoff put the model back into VRAM; the conversation re-prefills unless the disk tier held it.`);
            status('LLM warm — Basalt loaded.', 'done');
        }
        else {
            warn(`Basalt could not load ${model} (HTTP ${loaded.status || loaded.error || 'network'})${basaltHint(loaded)} — it loads on the next chat request.`);
            status('LLM asleep — the next chat turn loads it.', 'done');
        }
    }

    /**
     * Phase 2: unload ComfyUI checkpoints, wait for VRAM, then hand the card
     * back to the chat LLM — the llama-swap KV slot restore (restore == wake)
     * or Basalt's /v1/load. Runs with its own timeouts (never the caller's
     * abort signal) so an aborted generation still brings the LLM back.
     * Idempotent: a handoff is closed at most once.
     * @param {HandoffPlan|null} handoff plan produced by open()
     */
    async function close(handoff) {
        if (!handoff || handoff.closed) {
            return;
        }
        handoff.closed = true;
        const { comfy } = handoff;

        // Always free ComfyUI — whether or not an LLM was resident before the
        // job. This is the leg that used to be skipped whenever llama-swap
        // happened to be asleep.
        if (comfy) {
            const freed = await request(`${comfy}/free`, {
                method: 'POST',
                body: { unload_models: true, free_memory: true },
                timeoutMs: 5000,
            });
            if (freed.ok) {
                // /free applies after the running job drains, hence the poll.
                const wait = await waitForFreeVram(comfy, null);
                if (wait.ok) {
                    log(`VRAM freed after the image job (${Math.round(wait.freeMb)} MB free).`);
                }
                else {
                    warn(`VRAM wait after /free did not reach ${MIN_FREE_MB} MB (${wait.reason}); llama-server --fit on absorbs the overlap.`);
                }
            }
            else {
                const hint = (freed.status === 403 || freed.status === 405)
                    ? ' (ComfyUI launched without --enable-cors-header blocks browser-origin calls)'
                    : '';
                warn(`Comfy /free failed (HTTP ${freed.status || freed.error || 'network'})${hint} — ComfyUI keeps its models resident.`);
            }
        }

        if (handoff.engine === ENGINE_BASALT) {
            await wakeBasalt(handoff);
            return;
        }

        if (handoff.engine !== ENGINE_LLAMASWAP) {
            await restoreGeneric(handoff);
            return;
        }

        const { swap, llm, filename } = handoff;
        if (!swap || !llm) {
            return;
        }

        // No slot to restore (saved for another model, save failed, or a caller
        // that never prepared): boot the model without it — and when the
        // resident is Basalt, actually put the model back into VRAM (its
        // /health answers 200 while the model is still lazy-unloaded).
        if (!filename) {
            await wakeWithoutSlot(swap, llm, 'no saved slot for this model');
            await warmResidentIfBasalt(handoff);
            return;
        }

        status('Handoff: waking LLM (KV restore)…', 'busy');
        const encoded = encodeURIComponent(llm);
        const ids = encoded.includes('%2F') ? [encoded, encoded.replace(/%2F/g, '/')] : [encoded];
        for (const id of ids) {
            const restored = await request(`${swap}/upstream/${id}/slots/0?action=restore`, {
                method: 'POST',
                body: { filename },
                timeoutMs: 15000,
            });
            if (!restored.ok) {
                continue;
            }
            const n = Number(restored.data?.n_restored) || 0;
            const ms = Number(restored.data?.timings?.restore_ms) || 0;
            if (n > 0) {
                log(`KV slot restored: ${n} tokens, ${ms} ms for ${llm}`);
                status(`LLM warm — ${n} tokens restored.`, 'done');
            }
            else {
                warn('restore returned 0 tokens — llama-server booted with an empty cache.');
                status('LLM awake, cache empty — the next turn re-prefills.', 'done');
            }
            return;
        }

        // Fallback: boot the model through llama-swap without the saved slot,
        // then verify the resident actually came back warm (Basalt behind
        // llama-swap answers /health while its model is still unloaded).
        await wakeWithoutSlot(swap, llm, `no slot at ${filename}`);
        await warmResidentIfBasalt(handoff);
    }

    /**
     * Fire-and-forget close, chained so the next open() waits for it. Used on
     * the delivery path: the picture must reach the chat before the VRAM dance
     * runs, and the handoff must still be complete before another image starts.
     * @param {HandoffPlan|null} handoff
     * @returns {Promise<void>}
     */
    function closeLater(handoff) {
        if (!handoff) {
            return pendingClose;
        }
        pendingClose = pendingClose
            .then(() => close(handoff))
            .catch((error) => {
                warn(`VRAM handoff close failed: ${error?.message ?? error}`);
            });
        return pendingClose;
    }

    return { open, prepare, close, closeLater, waitForFreeVram };
}
