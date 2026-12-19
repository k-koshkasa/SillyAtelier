/**
 * Debug log — Atelier edition: every call the extension makes, with its payload.
 *
 * Pure DOM over debug-log.js. Read-only except for the capture switch, clear
 * and the "Copy log" button (a JSON snapshot of the entire in-memory history
 * for bug reports). Renders embedded in the Atelier's Debug section or
 * standalone.
 */
import { clearAll, getRuns, isCapturing, runLabel, setCapturing, snapshot, subscribe } from './debug-log.js';
import { glyph } from './glyphs.js';

/** Handles of debug windows created by this module, so a re-create closes the old one. */
const handles = new WeakMap();

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** @param {any} data */
function pretty(data) {
    if (data == null) {
        return '';
    }
    if (typeof data === 'string') {
        return data;
    }
    try {
        const text = JSON.stringify(data, null, 2);
        return text.length > 12000 ? `${text.slice(0, 12000)}\n… (${text.length - 12000} more chars)` : text;
    }
    catch {
        return String(data);
    }
}

/**
 * One entry row. `animate` adds the rise-in class for newly appended rows;
 * `delay` feeds the CSS stagger variable.
 * @param {any} entry
 * @param {number} index
 * @param {boolean} [animate]
 * @param {number} [delay]
 */
function entryHtml(entry, index, animate = true, delay = index) {
    return `
            <details class="k2a-dbg-entry${animate ? ' k2a-rise' : ''}" data-index="${index}" data-kind="${esc(entry.kind)}" style="--i:${animate ? Math.min(delay + 1, 6) : 0}">
              <summary>
                <span class="k2a-dbg-entry-caret" aria-hidden="true">${glyph('chevron-right')}</span>
                <span class="k2a-dbg-kind">${esc(entry.kind)}</span>
                <span class="k2a-dbg-entry-title">${esc(entry.title)}</span>
                <span class="k2a-dbg-at">${new Date(entry.at).toLocaleTimeString()}</span>
              </summary>
              <pre class="k2a-dbg-pre">${esc(pretty(entry.data))}</pre>
            </details>`;
}

/** @param {any} run */
function metaHtml(run) {
    return `
          <div class="k2a-dbg-meta k2a-rise">
            <div class="k2a-dbg-meta-top">
              <span class="k2a-eyebrow">Selected run</span>
              <span class="k2a-chip" id="krea2_debug_calls">${run.entries.length} call${run.entries.length === 1 ? '' : 's'}</span>
            </div>
            <p>${esc(run.meta?.summary || '')}</p>
          </div>`;
}

/**
 * @param {{host: HTMLElement, embedded?: boolean,
 *          draggable?: (win: HTMLElement, handle: HTMLElement, ignoreSelector?: string) => void}} options
 */
export function createDebugWindow(options) {
    const { host } = options;
    const embedded = options.embedded === true;
    if (!host) {
        throw new Error('the debug window needs a host');
    }
    const previous = document.getElementById('krea2_debug');
    if (previous) {
        const prevHandle = handles.get(previous);
        if (prevHandle) {
            try {
                prevHandle.close();
            }
            catch {
                previous.remove();
            }
        }
        else {
            previous.remove();
        }
    }

    host.insertAdjacentHTML('beforeend', `
      <div id="krea2_debug" class="k2a-dbg${embedded ? ' k2a-embed' : ' k2a-window k2a-window-dbg'}">
        <div id="krea2_debug_head" class="${embedded ? 'k2a-subhead' : 'k2a-panel-head'}" data-k2a-drag>
          ${embedded ? '' : `<span class="k2a-panel-mark">${glyph('braces')}</span>`}
          <span class="k2a-subhead-title">Call log</span>
          <span class="k2a-chip" id="krea2_debug_count">0</span>
          <span class="k2a-spacer"></span>
          <label class="k2a-check k2a-dbg-capture" title="Record new calls">
            <input type="checkbox" id="krea2_debug_capture" />
            <span class="k2a-check-ui" aria-hidden="true"></span>
            <span>Capture</span>
          </label>
          <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm" id="krea2_debug_copy" title="Copy the entire call history as JSON (for bug reports)">
            ${glyph('copy')}<span>Copy log</span>
          </button>
          <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm" id="krea2_debug_clear" title="Clear the log">
            ${glyph('trash')}<span>Clear</span>
          </button>
          ${embedded ? '' : `<button type="button" class="k2a-iconbtn" id="krea2_debug_close" title="Close" aria-label="Close">${glyph('x')}</button>`}
        </div>
        <div class="k2a-dbg-body">
          <aside class="k2a-dbg-runs-col" aria-label="Recorded runs">
            <div class="k2a-dbg-col-head"><span class="k2a-eyebrow">Runs</span></div>
            <div id="krea2_debug_runs" class="k2a-dbg-runs"></div>
          </aside>
          <div id="krea2_debug_entries" class="k2a-dbg-entries" aria-live="polite">
            <div class="k2a-empty"><b>No calls yet.</b></div>
          </div>
        </div>
      </div>`);

    const win = /** @type {HTMLElement} */ (document.getElementById('krea2_debug'));
    const head = /** @type {HTMLElement} */ (document.getElementById('krea2_debug_head'));
    const runsEl = /** @type {HTMLElement} */ (document.getElementById('krea2_debug_runs'));
    const entriesEl = /** @type {HTMLElement} */ (document.getElementById('krea2_debug_entries'));
    const countEl = /** @type {HTMLElement} */ (document.getElementById('krea2_debug_count'));
    const captureEl = /** @type {HTMLInputElement} */ (document.getElementById('krea2_debug_capture'));
    const copyBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('krea2_debug_copy'));

    if (!embedded && typeof options.draggable === 'function') {
        options.draggable(win, head, '#krea2_debug_close');
    }

    let selected = '';
    let pinnedByUser = false;

    // Incremental-render tracking: remember what is already in the DOM so a
    // new entry is appended instead of re-rendering (and re-animating) the log.
    let renderedRunId = '';
    /** @type {any} identity of the last entry row currently rendered for `renderedRunId` */
    let renderedLastEntry = null;
    let renderedRunsSig = '';
    let renderedEmpty = false;

    captureEl.checked = isCapturing();
    captureEl.addEventListener('change', () => {
        setCapturing(captureEl.checked);
        render();
    });

    function emptyEntriesHtml() {
        return `
                <div class="k2a-empty">
                    <span class="k2a-empty-numeral" aria-hidden="true">00</span>
                    <b>No calls yet.</b>
                </div>`;
    }

    function runsHtml(runs) {
        return runs.map((run, index) => `
                <button type="button" class="k2a-dbg-run${run.id === selected ? ' is-active' : ''}"
                        data-id="${esc(run.id)}" data-status="${esc(run.status || '')}">
                  <span class="k2a-dbg-run-index">${String(runs.length - index).padStart(2, '0')}</span>
                  <span class="k2a-dbg-run-copy">
                    <b class="k2a-dbg-run-label">${esc(runLabel(run))}</b>
                    <span class="k2a-dbg-run-title">${esc(run.meta?.trigger || run.meta?.label || '')}</span>
                  </span>
                  <span class="k2a-dbg-run-time">${new Date(run.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </button>`).join('');
    }

    function syncRunActive() {
        for (const el of runsEl.querySelectorAll('.k2a-dbg-run')) {
            el.classList.toggle('is-active', el.getAttribute('data-id') === selected);
        }
    }

    function render() {
        const runs = getRuns();
        countEl.textContent = String(runs.length);
        if (!pinnedByUser && runs.length) {
            selected = runs[0].id;
        }
        const run = runs.find((item) => item.id === selected) || runs[0] || null;
        if (run && run.id !== selected) {
            selected = run.id;
        }

        // The run list only changes when a run appears, ends or changes status.
        const runsSig = runs.map((item) => `${item.id}|${item.status}|${item.endedAt || 0}|${item.meta?.trigger || item.meta?.label || ''}`).join('~');
        if (runsSig !== renderedRunsSig) {
            renderedRunsSig = runsSig;
            runsEl.innerHTML = runs.length
                ? runsHtml(runs)
                : '<div class="k2a-empty k2a-empty-sm"><b>No runs yet.</b><span>Nothing has been recorded.</span></div>';
        }
        syncRunActive();

        if (!run) {
            if (renderedRunId !== '' || !renderedEmpty) {
                entriesEl.innerHTML = emptyEntriesHtml();
                renderedRunId = '';
                renderedLastEntry = null;
                renderedEmpty = true;
            }
            return;
        }
        renderedEmpty = false;

        if (run.id !== renderedRunId) {
            renderedRunId = run.id;
            renderedLastEntry = run.entries[run.entries.length - 1] || null;
            entriesEl.innerHTML = metaHtml(run)
                + run.entries.map((entry, index) => entryHtml(entry, index, true)).join('');
            return;
        }

        // Same run: update the call counter in place and append only new entries.
        const callsChip = entriesEl.querySelector('#krea2_debug_calls');
        if (callsChip) {
            callsChip.textContent = `${run.entries.length} call${run.entries.length === 1 ? '' : 's'}`;
        }
        if (!run.entries.length) {
            renderedLastEntry = null;
            return;
        }
        let startIndex = 0;
        if (renderedLastEntry) {
            const anchorIndex = run.entries.indexOf(renderedLastEntry);
            if (anchorIndex === -1) {
                // Trimmed past our anchor (buffer cap): rebuild this run's list.
                entriesEl.innerHTML = metaHtml(run)
                    + run.entries.map((entry, index) => entryHtml(entry, index, true)).join('');
                renderedLastEntry = run.entries[run.entries.length - 1];
                return;
            }
            startIndex = anchorIndex + 1;
            const domEntries = entriesEl.querySelectorAll('.k2a-dbg-entry');
            const keep = anchorIndex + 1;
            for (let i = 0; i < domEntries.length - keep; i += 1) {
                domEntries[i].remove();
            }
        }
        const fresh = run.entries.slice(startIndex);
        if (fresh.length) {
            entriesEl.insertAdjacentHTML('beforeend', fresh
                .map((entry, offset) => entryHtml(entry, startIndex + offset, true, 0))
                .join(''));
            renderedLastEntry = run.entries[run.entries.length - 1];
        }
    }

    runsEl.addEventListener('click', (event) => {
        const row = /** @type {HTMLElement} */ (event.target).closest('.k2a-dbg-run');
        if (!row) {
            return;
        }
        selected = row.getAttribute('data-id') || '';
        pinnedByUser = true;
        render();
    });

    document.getElementById('krea2_debug_clear')?.addEventListener('click', () => {
        clearAll();
        selected = '';
        pinnedByUser = false;
        renderedRunsSig = '';
        renderedRunId = '';
        renderedLastEntry = null;
        renderedEmpty = false;
        render();
    });

    // ---- Copy log: a JSON snapshot of the entire in-memory history ----------
    let copyTimer = 0;

    function flashCopy(label) {
        const span = copyBtn?.querySelector('span:last-child');
        if (!span) {
            return;
        }
        span.textContent = label;
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
            if (span.isConnected) {
                span.textContent = 'Copy log';
            }
        }, 1800);
    }

    function downloadJson(text) {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `sillyatelier-debug-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    copyBtn?.addEventListener('click', async () => {
        const text = JSON.stringify(snapshot(), null, 2);
        let copied = false;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                copied = true;
            }
        }
        catch {
            copied = false;
        }
        if (!copied) {
            try {
                downloadJson(text);
            }
            catch {
                // nothing else to try
            }
        }
        flashCopy(copied ? 'Copied' : 'Saved .json');
    });

    let closed = false;
    const unsubscribe = subscribe(() => {
        // Follow the newest run only while the user has not picked one.
        if (!pinnedByUser) {
            selected = getRuns()[0]?.id || '';
        }
        render();
    });

    render();

    const handle = {
        element: win,
        refresh: render,
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            clearTimeout(copyTimer);
            unsubscribe();
            win.remove();
        },
    };
    handles.set(win, handle);
    if (!embedded) {
        document.getElementById('krea2_debug_close')?.addEventListener('click', () => handle.close());
    }
    return handle;
}
