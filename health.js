/**
 * ComfyUI reachability semaphore for the Krea 2 panel.
 *
 * The extension can write a beautiful image prompt for a ComfyUI that is not
 * running, and the tool call makes the model offer pictures nobody can draw.
 * This module answers one question for every entry point — the wand, the tool
 * call, the deferred tool pipeline, a reference bake — "is ComfyUI there right
 * now?" — and the caller refuses to start (and unregisters the tool) when it is
 * not.
 *
 * Probing goes through SillyTavern's own server route
 * (`POST /api/sd/comfy/ping {url}`, which fetches `/system_stats` server-side):
 * the browser never has to satisfy ComfyUI's CORS, so a reachable ComfyUI is
 * reported reachable even when this page could not fetch it directly. Only when
 * that route does not exist (404/405, an older ST) does it ask ComfyUI directly,
 * and a direct fetch that fails without any HTTP status could be CORS rather
 * than a dead server, so that case stays `unknown` instead of becoming a false
 * `down`.
 *
 * DOM-free and dependency-injected, like vram.js — see test/health.test.mjs.
 *
 * Contract of `request(url, {method, body, timeoutMs})`:
 *   -> Promise<{ok: boolean, status: number, data: any, error?: string}>
 *   Never throws for network or HTTP errors.
 */

/** ComfyUI answered /system_stats. */
export const HEALTH_UP = 'up';
/** It did not answer, or the server said it could not reach it. */
export const HEALTH_DOWN = 'down';
/** Not asked yet, no URL configured, or the answer cannot be read (CORS). */
export const HEALTH_UNKNOWN = 'unknown';

/** How often the semaphore re-checks while the page is open, in ms. */
export const HEALTH_POLL_MS = 15000;
/** A check older than this is not trusted by a generation-time gate, in ms. */
export const HEALTH_STALE_MS = 5000;

/**
 * @param {object} deps
 * @param {(url: string, opts?: object) => Promise<{ok: boolean, status: number, data: any, error?: string}>} deps.request
 * @param {() => any} deps.settings current settings object
 * @param {(next: string, previous: string, reason?: string) => void} [deps.onChange] fired on transitions only
 * @param {number} [deps.intervalMs]
 * @param {() => number} [deps.now]
 */
export function createComfyHealth({
    request,
    settings,
    onChange = () => {},
    intervalMs = HEALTH_POLL_MS,
    now = () => Date.now(),
} = {}) {
    if (typeof request !== 'function') {
        throw new Error('createComfyHealth: request() is required');
    }
    if (typeof settings !== 'function') {
        throw new Error('createComfyHealth: settings() is required');
    }

    let state = HEALTH_UNKNOWN;
    let checkedAt = 0;
    let timer = null;
    let inflight = null;

    /** @param {string} next @param {string} [reason] */
    function settle(next, reason = '') {
        checkedAt = now();
        if (next === state) {
            return state;
        }
        const previous = state;
        state = next;
        try {
            onChange(next, previous, reason);
        }
        catch {
            // a broken listener must not break the probe
        }
        return state;
    }

    /**
     * One probe. Concurrent calls share the same request.
     * @returns {Promise<string>} the state after the probe
     */
    function probe() {
        if (inflight) {
            return inflight;
        }
        inflight = (async () => {
            const url = String(settings().url || '').trim().replace(/\/+$/, '');
            if (!url) {
                return settle(HEALTH_UNKNOWN, 'no ComfyUI URL');
            }
            const ping = await request('/api/sd/comfy/ping', { method: 'POST', body: { url }, timeoutMs: 5000 });
            if (ping.ok) {
                return settle(HEALTH_UP);
            }
            if (ping.status !== 404 && ping.status !== 405) {
                return settle(HEALTH_DOWN, ping.status > 0 ? `HTTP ${ping.status}` : String(ping.error || 'network error'));
            }
            // An ST without the ping route: ask ComfyUI itself. A browser fetch
            // that fails without a status may be CORS, not a dead server.
            const direct = await request(`${url}/system_stats`, { method: 'GET', timeoutMs: 4000 });
            if (direct.ok) {
                return settle(HEALTH_UP);
            }
            return direct.status > 0
                ? settle(HEALTH_DOWN, `HTTP ${direct.status}`)
                : settle(HEALTH_UNKNOWN, String(direct.error || 'unreadable (CORS?)'));
        })().finally(() => {
            inflight = null;
        });
        return inflight;
    }

    /** @returns {string} the last known state, without asking */
    function current() {
        return state;
    }

    /** @returns {boolean} */
    function isUp() {
        return state === HEALTH_UP;
    }

    /** @returns {number} ms since the last answer (Infinity before the first) */
    function age() {
        return checkedAt === 0 ? Infinity : now() - checkedAt;
    }

    /**
     * The last answer, probed again when it is older than `maxAgeMs`.
     * @param {number} [maxAgeMs]
     * @returns {Promise<string>}
     */
    async function ensureFresh(maxAgeMs = HEALTH_STALE_MS) {
        if (age() > maxAgeMs) {
            return probe();
        }
        return state;
    }

    /** Probe now and keep probing every `intervalMs`. */
    function start() {
        stop();
        void probe();
        timer = setInterval(() => { void probe(); }, intervalMs);
        if (typeof timer === 'object' && timer && typeof timer.unref === 'function') {
            timer.unref();          // node --test must not hang on the interval
        }
        return timer;
    }

    /** Stop the polling; the last state stays readable. */
    function stop() {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    }

    return { probe, current, isUp, age, ensureFresh, start, stop };
}
