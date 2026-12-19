/**
 * SillyAtelier relay — SillyTavern server plugin.
 *
 * The Atelier's VRAM handoff and its browser-side peer reads (reference
 * encoder probe, LoRA library scan) sometimes need to reach plain-http
 * loopback services (ComfyUI, llama-swap, Basalt, …) from a page that is
 * served over https or opened through a LAN / Tailscale address. The browser
 * cannot do that (mixed content, CORS, Host checks) while the SillyTavern
 * server process sits on the same machine as those services.
 *
 * This plugin registers:
 *
 *   POST /api/plugins/sillyatelier-relay/relay
 *     body: { url, method?: 'GET'|'POST', body?, headers?, timeoutMs? }
 *     -> upstream status + body passed through unchanged
 *     -> { error: "relay: ..." } with 502 when the relay itself failed
 *   GET  /api/plugins/sillyatelier-relay/health  -> { ok: true }
 *   POST /api/plugins/sillyatelier-relay/migrate
 *     body: { dryRun?: boolean }
 *     -> migrates pre-release data (Krea2Gen / krea2refs folders, chat media
 *        URLs, chat_metadata.krea2_refs, settings key krea2_gen) for the
 *        logged-in user; see migrate.mjs. Idempotent, backs up changed files.
 *
 * Safety properties: targets must be a loopback host over http(s), only GET
 * and POST are forwarded, redirects are NOT followed (status passthrough), the
 * timeout is capped, and the route sits behind SillyTavern's normal login and
 * CSRF middleware (it is a plugin router mounted after them).
 *
 * Install: copy this folder to <SillyTavern>/plugins/, set
 * `enableServerPlugins: true` in <SillyTavern>/config.yaml, restart
 * SillyTavern. No SillyTavern core file is modified.
 */

import { migrateUserData } from './migrate.mjs';

export const info = {
    id: 'sillyatelier-relay',
    name: 'SillyAtelier Relay',
    description: 'Loopback-only HTTP relay used by the SillyAtelier extension for VRAM handoff and ComfyUI peer reads.',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const ALLOWED_METHODS = new Set(['GET', 'POST']);
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 300000;
/** Hard cap on a relayed upstream response body, in bytes. The timeout bounds time, not size. */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/**
 * Validate and normalise a relay request body.
 * @param {any} body
 * @returns {{ ok: true, target: URL, method: 'GET'|'POST', timeoutMs: number, headers: Record<string,string>, payload: string|undefined } | { ok: false, status: number, error: string }}
 */
export function parseRelayRequest(body) {
    const { url, method, body: payload, timeoutMs, headers } = body ?? {};
    let target;
    try {
        target = new URL(String(url ?? ''));
    }
    catch {
        return { ok: false, status: 400, error: 'relay: a url is required' };
    }
    if ((target.protocol !== 'http:' && target.protocol !== 'https:') || !LOOPBACK_HOSTS.has(target.hostname)) {
        return { ok: false, status: 403, error: `relay: ${target.hostname} is not a loopback target` };
    }
    const verb = String(method ?? 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(verb)) {
        return { ok: false, status: 400, error: 'relay: GET or POST only' };
    }
    const asked = Number(timeoutMs);
    const timeout = Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
    /** @type {Record<string,string>} */
    const forward = {};
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
        for (const [key, value] of Object.entries(headers)) {
            if (typeof value === 'string' && key && !/[\r\n]/.test(key)) {
                forward[key] = value.replace(/[\r\n]+/g, ' ');
            }
        }
    }
    const hasBody = verb === 'POST' && payload !== null && payload !== undefined;
    return {
        ok: true,
        target,
        method: verb,
        timeoutMs: timeout,
        headers: forward,
        payload: hasBody ? JSON.stringify(payload) : undefined,
    };
}

/**
 * @param {import('express').Router} router router mounted at /api/plugins/sillyatelier-relay
 */
export function init(router) {
    router.get('/health', (_request, response) => {
        response.json({ ok: true, plugin: info.id });
    });

    router.post('/migrate', async (request, response) => {
        const dirs = request.user?.directories;
        if (!dirs?.userImages || !dirs?.root) {
            return response.status(400).json({ error: 'migrate: this request has no user directories' });
        }
        try {
            const summary = migrateUserData({
                root: dirs.root,
                userImages: dirs.userImages,
                chats: dirs.chats,
                groupChats: dirs.groupChats,
            }, { dryRun: request.body?.dryRun === true });
            return response.json({ ok: true, ...summary });
        }
        catch (error) {
            console.error(error);
            return response.status(500).json({ error: 'migrate: failed - see the SillyTavern server log' });
        }
    });

    router.post('/relay', async (request, response) => {
        const parsed = parseRelayRequest(request.body);
        if (!parsed.ok) {
            return response.status(parsed.status).json({ error: parsed.error });
        }
        const { target, method, timeoutMs, headers, payload } = parsed;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        request.socket?.on('close', () => controller.abort());
        try {
            /** @type {RequestInit} */
            const init = { method, signal: controller.signal, redirect: 'manual' };
            if (payload !== undefined) {
                init.headers = { 'Content-Type': 'application/json', ...headers };
                init.body = payload;
            }
            else if (Object.keys(headers).length) {
                init.headers = headers;
            }
            const upstream = await fetch(target.toString(), init);
            // Size cap: stream with a hard limit so a misbehaving loopback
            // service cannot bloat the ST server's memory (the timeout only
            // bounds time). Falls back to .text() for bodies without a reader.
            let text;
            if (upstream.body && typeof upstream.body.getReader === 'function') {
                const reader = upstream.body.getReader();
                /** @type {Buffer[]} */
                const chunks = [];
                let received = 0;
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) {
                        break;
                    }
                    received += value.byteLength;
                    if (received > MAX_RESPONSE_BYTES) {
                        await reader.cancel().catch(() => {});
                        throw new Error('relay: upstream response exceeded the size cap');
                    }
                    chunks.push(Buffer.from(value));
                }
                text = Buffer.concat(chunks).toString('utf8');
            } else {
                text = await upstream.text();
            }
            response.status(upstream.status);
            response.set('Content-Type', upstream.headers.get('content-type') ?? 'application/json');
            return response.send(text);
        }
        catch (error) {
            console.error(error);
            if (response.headersSent) {
                return undefined;
            }
            return response.status(502).json({ error: 'relay: upstream request failed - see the SillyTavern server log' });
        }
        finally {
            clearTimeout(timer);
        }
    });

    return router;
}
