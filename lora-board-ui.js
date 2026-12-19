/**
 * The LoRA library — Atelier edition.
 *
 * Pure DOM, no SillyTavern imports: the caller injects the host, the optional
 * drag helper and the handlers. The data model lives in lora-library.js; the
 * WHEN-draft prompt in lora-tools.js.
 *
 * Layout: a curator desk (rescan, draft missing WHENs, group filter), then a
 * scrolling stack of entry cards. Every field edits the library in place;
 * removal is membership only — the file on disk is never touched.
 */
import { resolveKeywords } from './lora-keywords.js';
import { normalizeGroups, libraryGroups, validateEntry } from './lora-library.js';
import { glyph } from './glyphs.js';

/** Handles of boards created by this module, so a re-create closes the old one. */
const handles = new WeakMap();

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Where an entry's keywords came from — shown on the card so the user knows
 * whether to override them.
 * @param {Record<string, any>} entry
 */
function keywordSource(entry) {
    const resolved = resolveKeywords(entry);
    if (!resolved.keywords.length) {
        return 'none — lora-manager has no Civitai trainedWords for this file (refresh its metadata there, or set an override)';
    }
    return `${resolved.keywords.join(', ')} [${resolved.source}]`;
}

/**
 * @param {{
 *   host: HTMLElement,
 *   embedded?: boolean,
 *   draggable?: (win: HTMLElement, handle: HTMLElement, ignoreSelector?: string) => void,
 *   list: () => Array<Record<string, any>>,
 *   update: (id: string, patch: Record<string, any>) => Promise<void>,
 *   remove: (id: string) => Promise<void>,
 *   scan: () => Promise<{ candidates: Array<Record<string, any>>; updated: number; missing: number; recovered: number }>,
 *   add: (entries: Array<Record<string, any>>) => Promise<void>,
 *   addManual: (input: {path: string, keywords: string, description: string}) => Promise<{added: number, skipped: number, entry: Record<string, any>}>,
 *   draftWhen: (id: string) => Promise<string | null>,
 * }} options
 */
export function createLoraBoardWindow(options) {
    const { host } = options;
    const embedded = options.embedded === true;
    if (!host) {
        throw new Error('the LoRA board needs a host element');
    }

    const previous = document.getElementById('krea2_lora_board');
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
      <div id="krea2_lora_board" class="k2a-lib${embedded ? ' k2a-embed' : ' k2a-window k2a-window-lib'}">
        <div id="krea2_lora_board_head" class="${embedded ? 'k2a-subhead' : 'k2a-panel-head'}" data-k2a-drag>
          ${embedded ? '' : `<span class="k2a-panel-mark">${glyph('books')}</span>`}
          <span class="k2a-subhead-title">LoRA library</span>
          <span class="k2a-chip" id="krea2_lora_count">0</span>
          <span class="k2a-spacer"></span>
          ${embedded ? '' : `<span class="k2a-grip" aria-hidden="true">${glyph('grip')}</span>
          <button type="button" id="krea2_lora_close" class="k2a-iconbtn" title="Close" aria-label="Close">${glyph('x')}</button>`}
        </div>

        <div class="k2a-lib-body">
          <section class="k2a-lib-desk k2a-rise">
            <details class="k2a-note">
              <summary>${glyph('chevron-right')}<span>Library rules</span></summary>
              <p>The model only sees entries with a <b>WHEN</b> line. Removing an entry never touches the file on disk; rescans refresh lora-manager data (tags, Civitai keywords) and keep your WHEN, override and group tags. Assigning a persona-locked LoRA to a character card tags it <b>Identity</b> automatically.</p>
            </details>

            <div class="k2a-lib-toolbar">
              <button type="button" id="krea2_lora_scan" class="k2a-btn k2a-btn-primary"
                      title="Rescan the ComfyUI disk via lora-manager: adds files not in the library yet (picker), refreshes tags/keywords on existing entries, and flags entries whose file vanished — nothing is ever removed">
                <span>Scan / rescan disk</span>
                <span class="k2a-btn-orb">${glyph('scan')}</span>
              </button>
              <button type="button" id="krea2_lora_draft_all" class="k2a-btn k2a-btn-outline"
                      title="Draft a WHEN line for every entry that has none — each draft opens prefilled for editing; nothing is saved until you press OK">
                <span>Draft missing WHENs</span>
                <span class="k2a-btn-orb">${glyph('sparkle')}</span>
              </button>
              <label class="k2a-field k2a-lib-groupfilter" title="Filter the library by group tag (e.g. Identity)">
                <span class="k2a-eyebrow">Group</span>
                <select id="krea2_lora_group_filter" class="k2a-select"><option value="">All groups</option></select>
              </label>
              <span id="krea2_lora_group_count" class="k2a-note k2a-lib-groupcount"></span>
            </div>

            <details class="k2a-note k2a-lib-manual">
              <summary>${glyph('chevron-right')}<span>Add a LoRA manually (no lora-manager needed)</span></summary>
              <div class="k2a-lib-manual-grid">
                <label class="k2a-field k2a-lib-field-wide">
                  <span>LoRA path <em>relative to ComfyUI's loras folder, or an absolute path (reduced to relative when possible)</em></span>
                  <input id="krea2_lora_manual_path" class="k2a-input" autocomplete="off"
                         placeholder="chars/jane.safetensors or C:/ComfyUI/models/loras/chars/jane.safetensors" />
                </label>
                <label class="k2a-field">
                  <span>Keyword <em>comma-separated trigger words</em></span>
                  <input id="krea2_lora_manual_keywords" class="k2a-input" autocomplete="off" placeholder="jane_token" />
                </label>
                <label class="k2a-field">
                  <span>Description <em>optional</em></span>
                  <input id="krea2_lora_manual_desc" class="k2a-input" autocomplete="off" placeholder="What it does" />
                </label>
              </div>
              <div class="k2a-lib-picker-actions">
                <button type="button" id="krea2_lora_manual_add" class="k2a-btn k2a-btn-primary k2a-btn-sm">Add to library</button>
              </div>
            </details>

            <div id="krea2_lora_status" class="k2a-status" data-phase="idle" role="status" aria-live="polite"></div>
            <div id="krea2_lora_picker" class="k2a-lib-picker" hidden></div>
          </section>

          <div id="krea2_lora_list" class="k2a-lib-list"></div>
        </div>
      </div>`;

    host.insertAdjacentHTML('beforeend', html);
    const win = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_board'));
    const head = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_board_head'));
    const list = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_list'));
    const status = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_status'));
    const count = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_count'));
    const picker = /** @type {HTMLElement} */ (document.getElementById('krea2_lora_picker'));
    const groupFilterSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('krea2_lora_group_filter'));
    const groupCount = /** @type {HTMLElement | null} */ (document.getElementById('krea2_lora_group_count'));

    /** The active group filter ('' = all groups); resets when its tag disappears. */
    let groupFilter = '';

    if (!embedded && typeof options.draggable === 'function') {
        options.draggable(win, head, '#krea2_lora_close');
    }

    /** @param {string} text @param {'idle'|'busy'|'ok'|'fail'} [phase] */
    function setStatus(text, phase = 'idle') {
        status.textContent = text;
        status.dataset.phase = phase;
    }

    /** One card per library entry. Every control patches the entry in place. */
    function render() {
        const all = options.list();
        if (groupFilterSelect) {
            const groups = libraryGroups(all);
            const keep = groupFilter;
            groupFilterSelect.innerHTML = '<option value="">All groups</option>'
                + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
            groupFilterSelect.value = groups.some((g) => g === keep) ? keep : '';
            groupFilter = groupFilterSelect.value;
        }
        const entries = groupFilter
            ? all.filter((/** @type {Record<string, any>} */ entry) => normalizeGroups(entry?.groups).some((g) => g.toLowerCase() === groupFilter.toLowerCase()))
            : all;
        count.textContent = String(entries.length);
        if (groupCount) {
            groupCount.textContent = groupFilter
                ? `${entries.length} of ${all.length} entries carry the group “${groupFilter}”`
                : `${all.length} entries total`;
        }
        if (!entries.length) {
            list.innerHTML = all.length
                ? `<div class="k2a-empty"><span class="k2a-empty-numeral" aria-hidden="true">00</span><b>No entries carry the group “${esc(groupFilter)}”.</b><span>Choose “All groups” above to see all ${all.length}.</span></div>`
                : '<div class="k2a-empty"><span class="k2a-empty-numeral" aria-hidden="true">00</span><b>The library is empty.</b><span>Scan the disk (lora-manager) or add a LoRA manually above.</span></div>';
            return;
        }
        list.innerHTML = entries.map((entry, index) => {
            const problems = validateEntry(entry).problems;
            const chips = problems.map((problem) => {
                const label = problem === 'no-when'
                    ? 'invisible to the model (no WHEN)'
                    : problem === 'no-keywords'
                        ? 'no keywords'
                        : problem === 'missing-file'
                            ? 'file missing on disk'
                            : problem === 'min-max'
                                ? 'min > max'
                                : problem;
                return `<span class="k2a-chip k2a-chip-warn" title="${esc(label)}">${esc(label)}</span>`;
            });
            const tunable = entry.tunable === true;
            const categories = Array.isArray(entry.categories) ? entry.categories : [];
            const groups = normalizeGroups(entry.groups);
            const tone = [
                problems.length ? 'is-warn' : '',
                entry.enabled === false ? 'is-off' : '',
            ].filter(Boolean).join(' ');
            return `
              <article class="k2a-card k2a-lib-card k2a-rise ${tone}" data-id="${esc(entry.id)}" style="--i:${Math.min(index + 1, 10)}">
                <div class="k2a-card-core k2a-lib-core">
                  <header class="k2a-lib-card-head">
                    <span class="k2a-ref-index">${String(index + 1).padStart(2, '0')}</span>
                    <h3 class="k2a-lib-title">${esc(entry.name)}</h3>
                    <div class="k2a-lib-chips">
                      ${groups.map((g) => `<span class="k2a-chip k2a-chip-group${g.toLowerCase() === 'identity' ? ' k2a-chip-identity' : ''}" title="Group tag">${esc(g)}</span>`).join('')}
                      ${chips.join('')}
                    </div>
                  </header>
                  <div class="k2a-lib-meta">
                    <span class="k2a-lib-path" title="${esc(entry.path)}">${esc(entry.path || '(no path)')}</span>
                    ${categories.length ? `<span class="k2a-lib-cats" title="Tags from lora-manager">tags: ${esc(categories.join(', '))}</span>` : ''}
                    <span class="k2a-lib-kw" title="Resolved trigger keywords">kw: ${esc(keywordSource(entry))}</span>
                  </div>

                  <div class="k2a-lib-fields">
                    <label class="k2a-field k2a-lib-field-wide">
                      <span>WHEN to invoke <em>the model's selection rule</em></span>
                      <textarea class="k2a-input k2a-lib-when" data-id="${esc(entry.id)}" data-field="when" rows="2"
                        placeholder="e.g. the moment shows the character in swimwear or lingerie">${esc(entry.when)}</textarea>
                    </label>
                    <label class="k2a-field">
                      <span>What it does <em>optional, UI detail only</em></span>
                      <input class="k2a-input k2a-lib-what" data-id="${esc(entry.id)}" data-field="what" value="${esc(entry.what)}" />
                    </label>
                    <label class="k2a-field">
                      <span>Keyword override <em>comma-separated; empty = auto-resolve</em></span>
                      <input class="k2a-input k2a-lib-kwover" data-id="${esc(entry.id)}" data-field="keywords"
                             value="${esc((entry.keywords || []).join(', '))}" placeholder="${esc(resolveKeywords(entry).keywords.join(', '))}" />
                    </label>
                    <label class="k2a-field k2a-lib-field-wide" title="Group tags sort and filter the database. Assigning a persona-locked LoRA to a character card adds Identity automatically.">
                      <span>Group tags <em>comma-separated</em></span>
                      <input class="k2a-input k2a-lib-groups" data-id="${esc(entry.id)}" data-field="groups"
                             value="${esc(groups.join(', '))}" placeholder="Identity, style, pose" />
                    </label>
                  </div>

                  <div class="k2a-lib-policy">
                    <label class="k2a-check">
                      <input type="checkbox" class="k2a-lib-enabled" data-id="${esc(entry.id)}" data-field="enabled" ${entry.enabled !== false ? 'checked' : ''}/>
                      <span class="k2a-check-ui" aria-hidden="true"></span><span>Enabled</span>
                    </label>
                    <label class="k2a-check" title="The model rates an effect 1-10; strength = min + (max - min) * effect/10">
                      <input type="checkbox" class="k2a-lib-tunable" data-id="${esc(entry.id)}" data-field="tunable" ${tunable ? 'checked' : ''}/>
                      <span class="k2a-check-ui" aria-hidden="true"></span><span>Tunable</span>
                    </label>
                    <div class="k2a-lib-nums">
                      <label class="k2a-lib-num" title="Strength when tunable and the model rates 1">
                        <span>min</span>
                        <input type="number" class="k2a-input k2a-lib-min" data-id="${esc(entry.id)}" data-field="min" step="0.05" min="0" max="2" value="${Number(entry.min) || 0}" ${tunable ? '' : 'disabled'} />
                      </label>
                      <label class="k2a-lib-num" title="Strength when tunable and the model rates 10">
                        <span>max</span>
                        <input type="number" class="k2a-input k2a-lib-max" data-id="${esc(entry.id)}" data-field="max" step="0.05" min="0" max="2" value="${Number.isFinite(Number(entry.max)) ? Number(entry.max) : 1}" ${tunable ? '' : 'disabled'} />
                      </label>
                      <label class="k2a-lib-num" title="Fixed strength when the entry is not tunable">
                        <span>strength</span>
                        <input type="number" class="k2a-input k2a-lib-strength" data-id="${esc(entry.id)}" data-field="strength" step="0.05" min="0" max="2" value="${Number.isFinite(Number(entry.strength)) ? Number(entry.strength) : 1}" ${tunable ? 'disabled' : ''} />
                      </label>
                    </div>
                    <div class="k2a-lib-actions">
                      <button type="button" class="k2a-btn k2a-btn-outline k2a-btn-sm k2a-lib-draft" data-id="${esc(entry.id)}"
                              title="Draft a WHEN line from the persisted description. Opens prefilled for editing — never auto-saved.">Draft WHEN</button>
                      <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm k2a-lib-del" data-id="${esc(entry.id)}"
                              title="Remove from the library (the file on disk is never touched)">Remove</button>
                    </div>
                  </div>
                </div>
              </article>`;
        }).join('');
    }

    groupFilterSelect?.addEventListener('change', () => {
        groupFilter = groupFilterSelect.value;
        render();
    });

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

    // ------------------------------ scan + picker ------------------------------

    /** @type {Array<Record<string, any>>} */
    let candidates = [];

    function renderPicker() {
        if (!candidates.length) {
            picker.hidden = true;
            picker.innerHTML = '';
            return;
        }
        picker.hidden = false;
        picker.innerHTML = [
            `<div class="k2a-lib-picker-head"><span class="k2a-eyebrow">New on disk</span><b>${candidates.length} LoRA${candidates.length === 1 ? '' : 's'} not in the library yet</b><span class="k2a-note">Pick the ones this install should offer.</span></div>`,
            `<div class="k2a-lib-picker-list">${candidates.map((entry) => `
              <label class="k2a-check k2a-lib-pick-row">
                <input type="checkbox" class="k2a-lib-pick" data-id="${esc(entry.id)}" checked />
                <span class="k2a-check-ui" aria-hidden="true"></span>
                <span class="k2a-lib-pick-copy"><b>${esc(entry.name)}</b><small>${esc(entry.path)}</small></span>
              </label>`).join('')}</div>`,
            `<div class="k2a-lib-picker-actions">
              <button type="button" id="krea2_lora_add" class="k2a-btn k2a-btn-primary k2a-btn-sm">Add checked</button>
              <button type="button" id="krea2_lora_dismiss" class="k2a-btn k2a-btn-quiet k2a-btn-sm">Dismiss</button>
            </div>`,
        ].join('');
    }

    document.getElementById('krea2_lora_scan')?.addEventListener('click', () => run(async () => {
        setStatus('Rescanning the ComfyUI disk via lora-manager…', 'busy');
        const result = await options.scan();
        candidates = result.candidates;
        renderPicker();
        const parts = [];
        if (result.candidates.length) {
            parts.push(`${result.candidates.length} new candidate${result.candidates.length === 1 ? '' : 's'} — check the ones to add`);
        }
        if (result.updated) parts.push(`${result.updated} refreshed`);
        if (result.missing) parts.push(`${result.missing} missing on disk`);
        if (result.recovered) parts.push(`${result.recovered} recovered`);
        setStatus(
            parts.length
                ? `Rescan: ${parts.join(', ')}.`
                : 'Rescan: nothing changed — the library matches the disk.',
            parts.length ? 'ok' : 'idle',
        );
    }));

    picker.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (target.closest('#krea2_lora_dismiss')) {
            candidates = [];
            renderPicker();
            setStatus('Picker dismissed.', 'idle');
            return;
        }
        if (target.closest('#krea2_lora_add')) {
            const checked = new Set(
                Array.from(picker.querySelectorAll('.k2a-lib-pick:checked'))
                    .map((input) => input.getAttribute('data-id') || ''),
            );
            const selected = candidates.filter((entry) => checked.has(entry.id));
            run(async () => {
                await options.add(selected);
                candidates = [];
                renderPicker();
                setStatus(`Added ${selected.length} entr${selected.length === 1 ? 'y' : 'ies'}. Write a WHEN line for each one you want the model to consider.`, 'ok');
            });
        }
    });

    // ------------------------------ manual add ------------------------------

    const manualPath = /** @type {HTMLInputElement|null} */ (document.getElementById('krea2_lora_manual_path'));
    const manualKeywords = /** @type {HTMLInputElement|null} */ (document.getElementById('krea2_lora_manual_keywords'));
    const manualDesc = /** @type {HTMLInputElement|null} */ (document.getElementById('krea2_lora_manual_desc'));
    document.getElementById('krea2_lora_manual_add')?.addEventListener('click', () => run(async () => {
        const path = String(manualPath?.value || '').trim();
        if (!path) {
            setStatus('Enter the LoRA path first.', 'fail');
            manualPath?.focus();
            return;
        }
        setStatus('Adding the LoRA…', 'busy');
        const result = await options.addManual({
            path,
            keywords: String(manualKeywords?.value || '').trim(),
            description: String(manualDesc?.value || '').trim(),
        });
        if (result.added) {
            if (manualPath) manualPath.value = '';
            if (manualKeywords) manualKeywords.value = '';
            if (manualDesc) manualDesc.value = '';
            setStatus(`Added “${result.entry?.name || path}”. Write a WHEN line so the model can consider it.`, 'ok');
        }
        else {
            setStatus(`“${result.entry?.name || path}” is already in the library.`, 'idle');
        }
    }));

    // ------------------------------ WHEN drafting ------------------------------

    document.getElementById('krea2_lora_draft_all')?.addEventListener('click', () => run(async () => {
        const pending = options.list().filter((entry) => !String(entry.when || '').trim());
        if (!pending.length) {
            setStatus('Every entry already has a WHEN line.', 'idle');
            return;
        }
        setStatus(`Drafting ${pending.length} WHEN line${pending.length === 1 ? '' : 's'}…`, 'busy');
        let saved = 0;
        for (const entry of pending) {
            const result = await options.draftWhen(entry.id);
            if (result) {
                saved += 1;
            }
        }
        setStatus(saved
            ? `Drafted and saved ${saved} of ${pending.length}.`
            : 'No drafts saved (cancelled or empty).', saved ? 'ok' : 'idle');
    }));

    // ------------------------------ card edits ------------------------------

    list.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const del = target.closest('.k2a-lib-del');
        if (del) {
            const id = del.getAttribute('data-id') || '';
            run(async () => {
                await options.remove(id);
                setStatus('Removed from the library (the file on disk is untouched).', 'ok');
            });
            return;
        }
        const draft = target.closest('.k2a-lib-draft');
        if (draft) {
            const id = draft.getAttribute('data-id') || '';
            run(async () => {
                setStatus('Drafting WHEN from the persisted description…', 'busy');
                const result = await options.draftWhen(id);
                setStatus(result ? 'WHEN saved.' : 'Draft cancelled.', result ? 'ok' : 'idle');
            });
        }
    });

    list.addEventListener('change', (event) => {
        const input = /** @type {HTMLInputElement} */ (event.target);
        const id = input.getAttribute('data-id') || '';
        const field = input.getAttribute('data-field') || '';
        if (!id || !field) {
            return;
        }
        /** @param {Record<string, any>} patch */
        const patch = (p) => run(async () => {
            await options.update(id, p);
            setStatus('Library updated.', 'ok');
        });
        if (field === 'when') {
            patch({ when: input.value });
            return;
        }
        if (field === 'what') {
            patch({ what: input.value });
            return;
        }
        if (field === 'keywords') {
            patch({ keywords: input.value.split(',').map((k) => k.trim()).filter(Boolean) });
            return;
        }
        if (field === 'groups') {
            patch({ groups: normalizeGroups(input.value) });
            return;
        }
        if (field === 'enabled') {
            patch({ enabled: input.checked });
            return;
        }
        if (field === 'tunable') {
            patch({ tunable: input.checked });
            return;
        }
        if (field === 'min') {
            patch({ min: Number(input.value) });
            return;
        }
        if (field === 'max') {
            patch({ max: Number(input.value) });
            return;
        }
        if (field === 'strength') {
            patch({ strength: Number(input.value) });
        }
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
        document.getElementById('krea2_lora_close')?.addEventListener('click', () => handle.close());
    }

    render();
    return handle;
}
