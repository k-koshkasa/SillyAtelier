// ============================================================================
// One line of news from the image pipeline.
//
// If the shared status bar (SillyTavern-GenStatus, window.STStatus) is present
// and enabled, the line goes there and is arbitrated with everything else on
// that bar. Otherwise this falls back to a toast — the same thing the pipeline
// did before it had a bar of its own.
//
// The lookup happens per call, never at import time: extension load order is
// not something we control.
// ============================================================================

/** Where each phase goes when there is no bar to write to. */
const TOAST_FOR = {
    busy: 'info',
    info: 'info',
    done: 'success',
    warn: 'warning',
    fail: 'error',
    idle: 'info',
};

const TITLE = 'SillyAtelier';

/**
 * @param {string} text
 * @param {'busy'|'done'|'warn'|'fail'|'info'} [phase]
 * @param {{hold?: number}} [opts]
 * @returns {boolean} true when the shared bar took the line
 */
export function notify(text, phase = 'busy', opts = {}) {
    const message = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!message) return false;

    const hub = globalThis.STStatus;
    if (hub && typeof hub.note === 'function') {
        try {
            if (hub.note('krea2', message, phase, { tag: 'SillyAtelier', ...opts })) return true;
        } catch (error) {
            console.warn('[SillyAtelier] the status bar refused the line, using a toast', error);
        }
    }

    toast(message, phase);
    return false;
}

/**
 * @param {string} message
 * @param {string} phase
 */
function toast(message, phase) {
    const toastr = globalThis.toastr;
    const kind = TOAST_FOR[phase] || 'info';
    if (!toastr || typeof toastr[kind] !== 'function') {
        console.log(`[SillyAtelier] ${message}`);
        return;
    }
    try {
        toastr[kind](message, TITLE);
    } catch {
        console.log(`[SillyAtelier] ${message}`);
    }
}

/** Whether the shared bar is available right now (for UI hints). */
export function hasStatusBar() {
    const hub = globalThis.STStatus;
    return Boolean(hub && typeof hub.note === 'function' && hub.enabled !== false);
}
