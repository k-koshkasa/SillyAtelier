/**
 * In-memory call log for the Krea 2 extension.
 *
 * Every generation opens a run; everything the extension sends or receives is
 * recorded against it. Nothing leaves the page, nothing is written to disk: the
 * buffer is bounded, and the debug window reads it live.
 *
 * DOM-free so it can be unit-tested.
 */

import { modeDisplay } from './prompt.js';

const MAX_RUNS = 40;
const MAX_ENTRIES_PER_RUN = 60;

/** @typedef {{id: string, startedAt: number, endedAt: number|null, status: string, meta: any,
 *             entries: Array<{at: number, kind: string, title: string, data: any}>}} DebugRun */

/** @type {DebugRun[]} */
let runs = [];
/** @type {Set<(runs: DebugRun[]) => void>} */
const subscribers = new Set();
let capturing = true;
let counter = 0;

/** @param {boolean} value */
export function setCapturing(value) {
    capturing = value !== false;
    notify();
    return capturing;
}

export function isCapturing() {
    return capturing;
}

/**
 * @param {any} [meta] what this run is (mode, trigger, chat, settings snapshot)
 * @returns {string|null} run id, or null when capture is off
 */
export function beginRun(meta = {}) {
    if (!capturing) {
        return null;
    }
    counter += 1;
    const run = {
        id: `${Date.now().toString(36)}-${counter}`,
        startedAt: Date.now(),
        endedAt: null,
        status: 'running',
        meta,
        entries: [],
    };
    runs.unshift(run);
    if (runs.length > MAX_RUNS) {
        runs = runs.slice(0, MAX_RUNS);
    }
    notify();
    return run.id;
}

/**
 * @param {string|null} runId
 * @param {string} kind short channel: 'llm' | 'refs' | 'comfy' | 'bake' | 'image' | 'error'
 * @param {string} title one line the user will scan
 * @param {any} [data] full payload, shown expanded
 */
export function record(runId, kind, title, data = null) {
    if (!runId || !capturing) {
        return;
    }
    const run = runs.find((item) => item.id === runId);
    if (!run) {
        return;
    }
    run.entries.push({ at: Date.now(), kind: String(kind), title: String(title), data });
    if (run.entries.length > MAX_ENTRIES_PER_RUN) {
        run.entries.splice(0, run.entries.length - MAX_ENTRIES_PER_RUN);
    }
    notify();
}

/**
 * @param {string|null} runId
 * @param {'ok'|'fail'|'cancelled'} [status]
 * @param {string} [note]
 */
export function endRun(runId, status = 'ok', note = '') {
    if (!runId) {
        return;
    }
    const run = runs.find((item) => item.id === runId);
    if (!run) {
        return;
    }
    run.endedAt = Date.now();
    run.status = status;
    if (note) {
        run.entries.push({ at: Date.now(), kind: 'note', title: note, data: null });
    }
    notify();
}

/** @returns {DebugRun[]} newest first (live array, do not mutate) */
export function getRuns() {
    return runs;
}

/** @param {string} runId */
export function getRun(runId) {
    return runs.find((item) => item.id === runId) || null;
}

export function clearAll() {
    runs = [];
    notify();
    return runs;
}

/**
 * Plain JSON-safe snapshot of the entire in-memory history (all runs, full
 * payloads, no truncation) for the "Copy log" bug-report button.
 * @returns {{app: string, exportedAt: string, capturing: boolean, runs: DebugRun[]}}
 */
export function snapshot() {
    return {
        app: 'SillyAtelier',
        exportedAt: new Date().toISOString(),
        capturing,
        runs: runs.map((run) => ({
            id: run.id,
            startedAt: run.startedAt,
            endedAt: run.endedAt,
            status: run.status,
            meta: run.meta,
            entries: run.entries.map((entry) => ({ ...entry })),
        })),
    };
}

/**
 * @param {(runs: DebugRun[]) => void} fn
 * @returns {() => void} unsubscribe
 */
export function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
}

function notify() {
    for (const fn of subscribers) {
        try {
            fn(runs);
        }
        catch {
            // a broken listener must not break capture
        }
    }
}

/** Human label for a run row. */
/** @param {DebugRun|null|undefined} run */
export function runLabel(run) {
    if (!run) {
        return '';
    }
    const mode = run.meta?.mode != null ? modeDisplay(run.meta.mode) : 'run';
    const refs = Number(run.meta?.refs) || 0;
    const ms = run.endedAt ? run.endedAt - run.startedAt : 0;
    return `${mode} · ${refs} ref(s) · ${run.status}${ms ? ` · ${(ms / 1000).toFixed(1)}s` : ''}`;
}
