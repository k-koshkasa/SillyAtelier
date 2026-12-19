/**
 * The reference board — Atelier edition.
 *
 * Pure DOM, no SillyTavern imports: the caller injects the host element, the
 * drag helper and the handlers. Layout: a composer card for drawing a new
 * reference, a pinned/frozen receipt, then the scrolling contact-sheet list of
 * reference cards. Actions sit on the cards and in the composer, never below
 * the fold.
 */
import { glyph } from './glyphs.js';

/** Handles of boards created by this module, so a re-create closes the old one. */
const handles = new WeakMap();

const KINDS = ['location', 'outfit', 'person', 'prop', 'style'];

const KIND_HINT = {
    location: 'An empty establishing view of the place.',
    outfit: 'The garment alone, worn by the character or laid flat.',
    person: 'A recurring minor character: a plain portrait fixing their face and build.',
    prop: 'The object alone.',
    style: 'A palette and texture study, no characters.',
};

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * @param {{
 *   host: HTMLElement,
 *   embedded?: boolean,
 *   draggable?: (win: HTMLElement, handle: HTMLElement, ignoreSelector?: string) => void,
 *   list: () => {concepts: any[], pinned: string[], frozen?: string[], charName?: string},
 *   bake: (input: {kind: string, label: string, description: string}) => Promise<any>,
 *   remove: (id: string) => Promise<void>,
 *   pin: (id: string, pinned: boolean) => Promise<void>,
 *   freeze?: (id: string, frozen: boolean) => Promise<void>,
 *   detail: (id: string, detail: number) => Promise<void>,
 *   clauseFor?: (concept: any, index: number) => string,
 * }} options
 */
export function createBoardWindow(options) {
    const { host } = options;
    const embedded = options.embedded === true;
    if (!host) {
        throw new Error('the board needs a host element');
    }

    const previous = document.getElementById('krea2_board');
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

    const html = `
      <div id="krea2_board" class="k2a-board${embedded ? ' k2a-embed' : ' k2a-window k2a-window-board'}">
        <div id="krea2_board_head" class="${embedded ? 'k2a-subhead' : 'k2a-panel-head'}" data-k2a-drag>
          ${embedded ? '' : `<span class="k2a-panel-mark">${glyph('frames')}</span>`}
          <span class="k2a-subhead-title">${embedded ? 'This chat' : 'Reference board'}</span>
          <span class="k2a-chip" id="krea2_board_count">0</span>
          <span class="k2a-spacer"></span>
          ${embedded ? '' : `<span class="k2a-grip" aria-hidden="true">${glyph('grip')}</span>
          <button type="button" id="krea2_board_close" class="k2a-iconbtn" title="Close" aria-label="Close">${glyph('x')}</button>`}
        </div>

        <div class="k2a-board-body">
          <section class="k2a-card k2a-ref-form-card k2a-rise" style="--i:1">
            <div class="k2a-card-core">
              <div class="k2a-card-head">
                <span class="k2a-eyebrow">New reference</span>
                <span class="k2a-card-index">Blank</span>
              </div>
              <div class="k2a-ref-form-grid">
                <label class="k2a-field">
                  <span>Kind</span>
                  <select id="krea2_board_kind" class="k2a-select" title="What kind of reference">
                    ${KINDS.map((kind) => `<option value="${kind}">${kind}</option>`).join('')}
                  </select>
                </label>
                <label class="k2a-field k2a-field-grow">
                  <span>Label</span>
                  <input id="krea2_board_label" class="k2a-input" placeholder="old mill" autocomplete="off" />
                </label>
              </div>
              <label class="k2a-field">
                <span>Description <em>optional</em></span>
                <textarea id="krea2_board_desc" class="k2a-input" rows="2"
                  placeholder="What it should look like — the label alone is enough."></textarea>
              </label>
              <div class="k2a-form-foot">
                <span id="krea2_board_hint" class="k2a-field-hint">${esc(KIND_HINT.location)}</span>
                <button type="button" id="krea2_board_bake" class="k2a-btn k2a-btn-primary">
                  <span>Draw reference</span>
                  <span class="k2a-btn-orb">${glyph('arrow-ne')}</span>
                </button>
              </div>
              <div id="krea2_board_status" class="k2a-status" data-phase="idle" role="status" aria-live="polite"></div>
            </div>
          </section>

          <div id="krea2_board_pins" class="k2a-ref-pins k2a-rise" style="--i:2"></div>
          <div id="krea2_board_list" class="k2a-ref-list"></div>
        </div>
      </div>`;

    host.insertAdjacentHTML('beforeend', html);
    const win = /** @type {HTMLElement} */ (document.getElementById('krea2_board'));
    const head = /** @type {HTMLElement} */ (document.getElementById('krea2_board_head'));
    const list = /** @type {HTMLElement} */ (document.getElementById('krea2_board_list'));
    const pins = /** @type {HTMLElement} */ (document.getElementById('krea2_board_pins'));
    const status = /** @type {HTMLElement} */ (document.getElementById('krea2_board_status'));
    const count = /** @type {HTMLElement} */ (document.getElementById('krea2_board_count'));

    if (!embedded && typeof options.draggable === 'function') {
        options.draggable(win, head, '#krea2_board_close');
    }

    /** @param {string} text @param {'idle'|'busy'|'ok'|'fail'} [phase] */
    function setStatus(text, phase = 'idle') {
        status.textContent = text;
        status.dataset.phase = phase;
    }

    function render() {
        const { concepts, pinned, frozen, charName } = options.list();
        count.textContent = String(concepts.length);
        const pinnedIds = new Set(pinned || []);
        const frozenIds = new Set(frozen || []);
        const forced = concepts.filter((c) => pinnedIds.has(c.id)).map((c) => c.label);
        const frozenLabels = concepts.filter((c) => frozenIds.has(c.id)).map((c) => c.label);
        pins.innerHTML = `
            <div class="k2a-ref-pin-line${forced.length ? ' is-forced' : ''}">
                <span class="k2a-ref-pin-dot" aria-hidden="true"></span>
                <span>${forced.length
                    ? `<b>Forced into the next picture</b> — ${esc(forced.join(', '))}`
                    : '<b>Nothing forced.</b> Pin a concept to put it in the next picture regardless of the prompt.'}</span>
            </div>
            ${frozenLabels.length
                ? `<div class="k2a-ref-pin-line is-frozen"><span class="k2a-ref-pin-dot" aria-hidden="true"></span><span><b>Frozen</b> — never picked automatically: ${esc(frozenLabels.join(', '))}</span></div>`
                : ''}`;

        if (!concepts.length) {
            list.innerHTML = `
                <div class="k2a-empty k2a-rise" style="--i:3">
                    <span class="k2a-empty-numeral" aria-hidden="true">01</span>
                    <b>No references yet.</b>
                    <span>Draw one above${charName ? ` for ${esc(charName)}` : ''}, or tag one in a scene and it will be baked for this chat.</span>
                </div>`;
            return;
        }
        list.innerHTML = concepts.map((concept, index) => {
            const detail = Number(concept.detail_px) || 0;
            const tokens = detail ? Math.round(detail / 32) ** 2 : 0;
            const isPinned = pinnedIds.has(concept.id);
            const isFrozen = frozenIds.has(concept.id);
            const clause = typeof options.clauseFor === 'function'
                ? options.clauseFor({ ...concept }, index)
                : '';
            const tone = [
                isPinned ? 'is-pinned' : '',
                isFrozen ? 'is-frozen' : '',
                isPinned ? '' : (isFrozen ? 'is-muted' : ''),
            ].filter(Boolean).join(' ');
            return `
              <article class="k2a-card k2a-ref-card k2a-rise ${tone}" data-id="${esc(concept.id)}"
                       data-kind="${esc(concept.kind)}" style="--i:${index + 2}">
                <div class="k2a-card-core k2a-ref-core">
                  <div class="k2a-ref-media">
                    <img class="k2a-ref-thumb" src="${esc(concept.image)}" alt="${esc(concept.label)}" loading="lazy" />
                    <span class="k2a-kind k2a-kind-${esc(concept.kind)}">${esc(concept.kind)}</span>
                  </div>
                  <div class="k2a-ref-body">
                    <div class="k2a-ref-title-row">
                      <span class="k2a-ref-index">${String(index + 1).padStart(2, '0')}</span>
                      <h3 class="k2a-ref-title">${esc(concept.label)}</h3>
                      <span class="k2a-ref-origin">${esc(concept.origin || '')}</span>
                    </div>
                    <div class="k2a-ref-meta">
                      <span class="k2a-ref-tokens">${tokens ? `~${tokens} tokens` : 'no detail — skipped'}</span>
                      <label class="k2a-ref-detail-field">
                        <span>Detail px</span>
                        <input class="k2a-input k2a-ref-detail" type="number" min="256" max="2048" step="32"
                               value="${detail || ''}" data-id="${esc(concept.id)}" />
                      </label>
                    </div>
                    ${clause ? `<p class="k2a-ref-clause">${esc(clause)}</p>` : ''}
                  </div>
                  <div class="k2a-ref-actions" role="group" aria-label="Reference actions">
                    <button type="button" class="k2a-iconbtn k2a-iconbtn-round k2a-ref-act k2a-ref-pin${isPinned ? ' is-on' : ''}"
                            data-id="${esc(concept.id)}" data-act="pin" aria-pressed="${isPinned}"
                            title="${isPinned ? 'Stop forcing this concept' : 'Force this concept into the next picture'}"
                            aria-label="${isPinned ? 'Release' : 'Force'}">${glyph('pin')}</button>
                    <button type="button" class="k2a-iconbtn k2a-iconbtn-round k2a-ref-act k2a-ref-freeze${isFrozen ? ' is-on' : ''}"
                            data-id="${esc(concept.id)}" data-act="freeze" aria-pressed="${isFrozen}"
                            title="${isFrozen ? 'Allow automatic selection again' : 'Never pick this concept automatically'}"
                            aria-label="${isFrozen ? 'Unfreeze' : 'Freeze'}">${glyph('frost')}</button>
                    <button type="button" class="k2a-iconbtn k2a-iconbtn-round k2a-ref-act k2a-ref-del"
                            data-id="${esc(concept.id)}" data-act="delete"
                            title="Delete this reference" aria-label="Delete">${glyph('trash')}</button>
                  </div>
                </div>
              </article>`;
        }).join('');
    }

    let working = false;
    /** @param {() => Promise<any>} job */
    async function run(job) {
        if (working) {
            return;
        }
        working = true;
        try {
            await job();
        }
        catch (error) {
            setStatus(String(/** @type {any} */ (error)?.message ?? error), 'fail');
        }
        finally {
            working = false;
            render();
        }
    }

    const kindSelect = /** @type {HTMLSelectElement} */ (document.getElementById('krea2_board_kind'));
    const labelInput = /** @type {HTMLInputElement} */ (document.getElementById('krea2_board_label'));
    const descInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('krea2_board_desc'));
    const bakeButton = /** @type {HTMLButtonElement} */ (document.getElementById('krea2_board_bake'));
    const hint = /** @type {HTMLElement} */ (document.getElementById('krea2_board_hint'));

    kindSelect.addEventListener('change', () => {
        hint.textContent = KIND_HINT[kindSelect.value] || '';
    });

    bakeButton.addEventListener('click', () => run(async () => {
        const label = labelInput.value.trim();
        if (!label) {
            throw new Error('Give the reference a label first.');
        }
        setStatus(`Drawing “${label}”…`, 'busy');
        await options.bake({ kind: kindSelect.value, label, description: descInput.value.trim() });
        labelInput.value = '';
        descInput.value = '';
        setStatus(`“${label}” is on the board.`, 'ok');
    }));

    labelInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            bakeButton.click();
        }
    });

    list.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const act = target.closest('[data-act]');
        if (!act) {
            return;
        }
        const id = act.getAttribute('data-id') || '';
        const kind = act.getAttribute('data-act');
        if (kind === 'delete') {
            run(async () => {
                await options.remove(id);
                setStatus('Removed.', 'ok');
            });
            return;
        }
        if (kind === 'pin') {
            const { pinned } = options.list();
            const next = !(pinned || []).includes(id);
            run(async () => {
                await options.pin(id, next);
                setStatus(next ? 'Forced into the next picture.' : 'Released.', 'ok');
            });
            return;
        }
        if (kind === 'freeze' && typeof options.freeze === 'function') {
            const { frozen } = options.list();
            const next = !(frozen || []).includes(id);
            run(async () => {
                await options.freeze?.(id, next);
                setStatus(next
                    ? 'Frozen — this concept will never be picked automatically.'
                    : 'Unfrozen — this concept can be picked again.', 'ok');
            });
        }
    });

    list.addEventListener('change', (event) => {
        const input = /** @type {HTMLInputElement} */ (event.target);
        if (!input.classList.contains('k2a-ref-detail')) {
            return;
        }
        const id = input.getAttribute('data-id') || '';
        run(async () => {
            await options.detail(id, Number(input.value));
            setStatus('Detail updated.', 'ok');
        });
    });

    let closed = false;
    const handle = {
        element: win,
        refresh: render,
        close: () => {
            if (closed) {
                return;
            }
            closed = true;
            win.remove();
        },
        setStatus,
    };
    handles.set(win, handle);
    if (!embedded) {
        document.getElementById('krea2_board_close')?.addEventListener('click', () => handle.close());
    }

    render();
    return handle;
}
