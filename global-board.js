/**
 * All-chats reference browser — Atelier edition.
 *
 * Read-only on purpose: scans every chat's metadata and shows what is stored,
 * grouped by character and then by chat. Destructive actions stay in the
 * per-chat board, where the chat they affect is unambiguous.
 *
 * Pure DOM; the caller supplies the host, the optional drag helper and the
 * loader. Renders embedded inside the Atelier's References section, or as a
 * standalone window when `embedded` is false.
 */
import { glyph } from './glyphs.js';

/** Handles of browsers created by this module, so a re-create closes the old one. */
const handles = new WeakMap();

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** @param {string} path */
function imageSrc(path) {
    const value = String(path || '');
    if (!value) {
        return '';
    }
    return /^(https?:|\/|data:)/.test(value) ? value : `/${value.replace(/^\/+/, '')}`;
}

/** @param {number} ms */
function when(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) {
        return '';
    }
    const date = new Date(n);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * @param {{
 *   host: HTMLElement,
 *   embedded?: boolean,
 *   draggable?: (win: HTMLElement, handle: HTMLElement, ignoreSelector?: string) => void,
 *   load: (onProgress?: (progress: {done: number, total: number, refs: number, chats: number}) => void) => Promise<{sections: Array<any>, total: number, chatCount: number}>,
 * }} options
 */
export function createGlobalBoardWindow(options) {
    const { host } = options;
    const embedded = options.embedded === true;
    if (!host) {
        throw new Error('the reference browser needs a host element');
    }
    const previous = document.getElementById('krea2_global');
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
    const ac = new AbortController();
    const listenerOptions = { signal: ac.signal };

    host.insertAdjacentHTML('beforeend', `
      <div id="krea2_global" class="k2a-glb${embedded ? ' k2a-embed' : ' k2a-window k2a-window-glb'}">
        <div id="krea2_global_head" class="${embedded ? 'k2a-subhead' : 'k2a-panel-head'}" data-k2a-drag>
          ${embedded ? '' : `<span class="k2a-panel-mark">${glyph('archive')}</span>`}
          <span class="k2a-subhead-title">${embedded ? 'All chats' : 'All references'}</span>
          <span class="k2a-chip" id="krea2_global_count">…</span>
          <span class="k2a-spacer"></span>
          <button type="button" class="k2a-iconbtn" id="krea2_global_refresh" title="Rescan chats" aria-label="Rescan chats">${glyph('refresh')}</button>
          ${embedded ? '' : `<button type="button" class="k2a-iconbtn" id="krea2_global_close" title="Close" aria-label="Close">${glyph('x')}</button>`}
        </div>
        <div class="k2a-glb-filter">
          <label class="k2a-search">
            <span class="k2a-search-icon">${glyph('search')}</span>
            <input id="krea2_global_search" class="k2a-input" placeholder="Filter by label, chat or character" autocomplete="off" />
          </label>
          <select id="krea2_global_kind" class="k2a-select" aria-label="Filter by kind">
            <option value="">All kinds</option>
            <option value="location">Location</option>
            <option value="outfit">Outfit</option>
            <option value="person">Person</option>
            <option value="prop">Prop</option>
            <option value="style">Style</option>
          </select>
        </div>
        <div id="krea2_global_status" class="k2a-status k2a-glb-status" data-phase="idle" role="status" aria-live="polite"></div>
        <div id="krea2_global_body" class="k2a-glb-body"></div>
      </div>`);

    const win = /** @type {HTMLElement} */ (document.getElementById('krea2_global'));
    const head = /** @type {HTMLElement} */ (document.getElementById('krea2_global_head'));
    const body = /** @type {HTMLElement} */ (document.getElementById('krea2_global_body'));
    const status = /** @type {HTMLElement} */ (document.getElementById('krea2_global_status'));
    const count = /** @type {HTMLElement} */ (document.getElementById('krea2_global_count'));
    const search = /** @type {HTMLInputElement} */ (document.getElementById('krea2_global_search'));
    const kindSelect = /** @type {HTMLSelectElement} */ (document.getElementById('krea2_global_kind'));
    // The preview covers the Atelier folio (or the standalone window), not the
    // whole page: absolute inside the nearest positioned frame.
    const previewHost = /** @type {HTMLElement} */ (win.closest('.k2a-frame') || win);

    if (!embedded && typeof options.draggable === 'function') {
        options.draggable(win, head, '#krea2_global_close');
    }

    /** @type {{sections: Array<any>, total: number, chatCount: number}|null} */
    let data = null;
    let closed = false;

    /**
     * @param {any} concept
     * @param {any} chat
     * @param {any} section
     */
    function matches(concept, chat, section) {
        const needle = search.value.trim().toLowerCase();
        const kind = kindSelect.value;
        if (kind && concept.kind !== kind) {
            return false;
        }
        if (!needle) {
            return true;
        }
        return [concept.label, concept.kind, chat.file, section.name]
            .some((value) => String(value || '').toLowerCase().includes(needle));
    }

    function render() {
        if (!data) {
            body.innerHTML = '<div class="k2a-empty"><b>Scanning chats…</b><span>Reading chat metadata.</span></div>';
            return;
        }
        const sections = [];
        let shownRefs = 0;
        let shownChats = 0;

        for (const section of data.sections) {
            const chats = [];
            for (const chat of section.chats) {
                const items = chat.items.filter((/** @type {any} */ concept) => matches(concept, chat, section));
                if (!items.length) {
                    continue;
                }
                shownChats += 1;
                shownRefs += items.length;
                chats.push(`
                  <div class="k2a-glb-chat">
                    <div class="k2a-glb-chatname">
                      <span class="k2a-glb-chatfile">${esc(chat.file)}</span>
                      ${chat.date ? `<span class="k2a-glb-chatdate">${esc(when(chat.date))}</span>` : ''}
                    </div>
                    <div class="k2a-glb-items">${items.map((/** @type {any} */ concept) => card(concept, chat)).join('')}</div>
                  </div>`);
            }
            if (!chats.length) {
                continue;
            }
            sections.push(`
              <section class="k2a-glb-section">
                <div class="k2a-glb-char">
                  ${section.avatar ? `<img class="k2a-glb-avatar" src="/characters/${esc(section.avatar)}" alt="" />` : ''}
                  <b>${esc(section.name)}</b>
                  <span class="k2a-glb-rule" aria-hidden="true"></span>
                  <span class="k2a-glb-sub">${chats.length} chat${chats.length === 1 ? '' : 's'}</span>
                </div>
                ${chats.join('')}
              </section>`);
        }

        count.textContent = `${shownRefs} / ${data.total}`;
        body.innerHTML = sections.length
            ? sections.join('')
            : `<div class="k2a-empty"><span class="k2a-empty-numeral" aria-hidden="true">00</span><b>${data.total ? 'Nothing matches that filter.' : 'No references elsewhere yet.'}</b><span>${data.total ? 'Try another label, kind or clear the search.' : 'References are stored per chat. Once other chats have a board, they will appear here.'}</span></div>`;
        status.dataset.phase = 'idle';
        status.textContent = data.total
            ? `${data.chatCount} chat${data.chatCount === 1 ? '' : 's'} hold references · showing ${shownChats} with ${shownRefs} match${shownRefs === 1 ? '' : 'es'}`
            : `Scanned ${data.sections.length} character(s) with references.`;
    }

    /**
     * @param {any} concept
     * @param {any} chat
     */
    function card(concept, chat) {
        const detail = Number(concept.detail_px) || 0;
        const tokens = detail ? Math.round(detail / 32) ** 2 : 0;
        const pinned = (chat.pinned || []).includes(concept.id);
        const frozen = (chat.frozen || []).includes(concept.id);
        return `
          <button type="button" class="k2a-glb-card" data-src="${esc(imageSrc(concept.image))}" data-label="${esc(concept.label)}"
               data-meta="${esc(`${concept.kind} · ${detail || 'no detail'}${tokens ? ` · ~${tokens} tokens` : ''}`)}"
               data-path="${esc(concept.image)}" title="${esc(concept.prompt || '')}">
            <img class="k2a-glb-thumb" src="${esc(imageSrc(concept.image))}" alt="${esc(concept.label)}" loading="lazy" />
            <span class="k2a-glb-meta">
              <span class="k2a-kind k2a-kind-${esc(concept.kind)}">${esc(concept.kind)}</span>
              <b>${esc(concept.label)}</b>
              <span class="k2a-glb-detail">${detail ? `${detail}px` : 'no detail'}</span>
              ${pinned ? '<span class="k2a-glb-pin">forced</span>' : ''}
              ${frozen ? '<span class="k2a-glb-pin is-frozen">frozen</span>' : ''}
            </span>
          </button>`;
    }

    let loading = false;

    /**
     * Load once per open: switching scopes or reopening the section reuses the
     * last scan; the refresh button (force) rescans.
     * @param {boolean} [force]
     */
    async function refresh(force = false) {
        if (data && !force) {
            render();
            return;
        }
        if (loading) {
            return;
        }
        loading = true;
        status.dataset.phase = 'busy';
        status.textContent = 'Scanning chats…';
        body.innerHTML = '<div class="k2a-empty"><b>Reading chat metadata…</b></div>';
        try {
            const loaded = await options.load((progress) => {
                if (loading && !closed && progress) {
                    const chars = Number(progress.total) || 0;
                    status.textContent = `Scanning chats… ${progress.done}/${chars} character${chars === 1 ? '' : 's'}`
                        + (progress.refs ? ` · ${progress.refs} reference${progress.refs === 1 ? '' : 's'} so far` : '');
                }
            });
            loading = false;
            if (closed) {
                return;
            }
            data = loaded;
            render();
        }
        catch (error) {
            loading = false;
            if (closed) {
                return;
            }
            data = null;
            status.dataset.phase = 'fail';
            body.innerHTML = `<div class="k2a-empty"><b>Scan failed.</b><span>${esc(/** @type {any} */ (error)?.message ?? error)}</span></div>`;
            status.textContent = '';
        }
    }

    // Inline preview: big picture + path, so a concept can be inspected without
    // leaving the Atelier.
    body.addEventListener('click', (event) => {
        const cardEl = /** @type {HTMLElement} */ (event.target).closest('.k2a-glb-card');
        if (!cardEl) {
            return;
        }
        const existing = previewHost.querySelector('.k2a-glb-preview');
        if (existing) {
            existing.remove();
            return;
        }
        previewHost.insertAdjacentHTML('beforeend', `
          <div class="k2a-glb-preview" data-k2a-glb-preview>
            <div class="k2a-glb-preview-card">
              <button type="button" class="k2a-iconbtn k2a-glb-preview-close" title="Close preview" aria-label="Close preview">${glyph('x')}</button>
              <div class="k2a-glb-preview-media"><img src="${esc(cardEl.getAttribute('data-src') || '')}" alt="" /></div>
              <div class="k2a-glb-preview-meta">
                <span class="k2a-eyebrow">Reference</span>
                <b>${esc(cardEl.getAttribute('data-label') || '')}</b>
                <span>${esc(cardEl.getAttribute('data-meta') || '')}</span>
                <code>${esc(cardEl.getAttribute('data-path') || '')}</code>
              </div>
            </div>
          </div>`);
    }, listenerOptions);

    // The overlay covers the cards, so it has to close itself — otherwise the
    // only way out is reloading the page.
    previewHost.addEventListener('click', (event) => {
        const overlay = /** @type {HTMLElement} */ (event.target).closest('.k2a-glb-preview');
        if (!overlay) {
            return;
        }
        const target = /** @type {HTMLElement} */ (event.target);
        if (target === overlay || target.closest('.k2a-glb-preview-close') || target.closest('.k2a-glb-preview-meta')) {
            overlay.remove();
        }
    }, listenerOptions);

    search.addEventListener('input', render, listenerOptions);
    kindSelect.addEventListener('change', render, listenerOptions);
    document.getElementById('krea2_global_refresh')?.addEventListener('click', () => void refresh(true), listenerOptions);

    const handle = {
        element: win,
        refresh: () => refresh(false),
        rescan: () => refresh(true),
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            loading = false;
            ac.abort();
            for (const overlay of previewHost.querySelectorAll('.k2a-glb-preview')) {
                overlay.remove();
            }
            win.remove();
        },
    };
    handles.set(win, handle);
    if (!embedded) {
        document.getElementById('krea2_global_close')?.addEventListener('click', () => handle.close());
    }

    void refresh();

    return handle;
}
