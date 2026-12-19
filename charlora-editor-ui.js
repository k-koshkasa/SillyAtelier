/**
 * charlora-editor-ui.js — the Character LoRA block inside the character editor.
 *
 * Pure DOM, no SillyTavern imports: the caller (charlora.js) injects the host,
 * the state reader and the action handlers. Atelier edition: a warm paper
 * insert with a switch, one double-bezel card per assigned LoRA, a library
 * picker and a bulk-add panel. Data model unchanged: entries are
 * {enabled, keyword, path, weight, persona_lock}.
 */
import { resolveKeywords } from './lora-keywords.js';
import { libraryGroups } from './lora-library.js';
import { glyph } from './glyphs.js';

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** @param {Record<string, any>} entry */
function groupsOf(entry) {
    return (Array.isArray(entry?.groups) ? entry.groups : []).map((g) => String(g)).filter(Boolean);
}

/** True when the library entry carries the Identity group tag. */
function hasIdentityGroup(entry) {
    return groupsOf(entry).some((g) => g.toLowerCase() === 'identity');
}

/** @param {HTMLElement} el @param {boolean} on */
function show(el, on) {
    if (el) el.style.display = on ? '' : 'none';
}

/**
 * @param {{
 *   host: HTMLElement,
 *   before?: HTMLElement | null,
 *   getState: () => {
 *     available: boolean,
 *     enabled: boolean,
 *     entries: Array<Record<string, any>>,
 *     library: Array<Record<string, any>>,
 *   },
 *   actions: {
 *     setEnabled: (enabled: boolean) => void,
 *     setEntry: (index: number, patch: Record<string, any>) => void,
 *     removeEntry: (index: number) => void,
 *     addFromLibrary: (libraryEntry: Record<string, any>) => { added: boolean; skipped: boolean },
 *     addManual: () => void,
 *     bulkAdd: (text: string) => { added: number; skipped: number; unresolved: string[]; resolved: Array<{ name: string; matchedBy: string }> },
 *     openLibraryBoard: () => void,
 *   },
 * }} options
 */
export function createCharloraEditor(options) {
    const { host } = options;
    if (!host) {
        throw new Error('the Character LoRA editor needs a host element');
    }

    document.getElementById('charlora-block')?.remove();

    // Local UI state — never persisted, never part of the card.
    const ui = { pickerOpen: false, bulkOpen: false, query: '', group: '', bulkText: '', bulkStatus: '' };

    const root = document.createElement('div');
    root.id = 'charlora-block';
    root.className = 'inline-drawer charlora k2a-id';
    root.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header k2a-id-head">
            <div class="k2a-id-headcopy">
                <span class="k2a-id-mark">${glyph('idcard')}</span>
                <h4>
                    <span class="k2a-id-title">Character LoRA</span>
                    <small>image generation</small>
                </h4>
            </div>
            <span class="inline-drawer-icon down k2a-id-chev">${glyph('chevron-down')}</span>
        </div>
        <div class="inline-drawer-content k2a-id-content" style="display: none;">
            <div class="k2a-id-paper">
                <div class="k2a-id-unavailable k2a-note">Save this character first, then set its LoRA.</div>
                <div class="k2a-id-main">
                    <div class="k2a-id-master-row">
                        <span class="k2a-id-master-copy">
                            <b>Apply these LoRAs to images for this character</b>
                        </span>
                        <label class="k2a-check k2a-check-switch" title="Apply these LoRAs to images generated for this character">
                            <input type="checkbox" class="charlora-master-check">
                            <span class="k2a-check-ui" aria-hidden="true"></span>
                            <span class="k2a-sr">Apply these LoRAs to images generated for this character</span>
                        </label>
                    </div>
                    <div class="k2a-id-summary charlora-summary"></div>
                    <div class="k2a-id-entries charlora-entries"></div>
                    <div class="k2a-id-actions charlora-actions">
                        <button type="button" class="k2a-btn k2a-btn-outline k2a-btn-sm" data-act="library"
                            title="Pick a LoRA from the curated library instead of typing a path">${glyph('books')}<span>Add from library…</span></button>
                        <button type="button" class="k2a-btn k2a-btn-outline k2a-btn-sm" data-act="bulk"
                            title="Paste several LoRAs by library name at once">${glyph('file')}<span>Bulk add by name…</span></button>
                        <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm" data-act="manual"
                            title="Add an empty entry and type the file path by hand">${glyph('plus')}<span>Manual path</span></button>
                    </div>
                    <div class="k2a-id-picker charlora-picker" style="display:none;"></div>
                    <div class="k2a-id-bulk charlora-bulk" style="display:none;"></div>
                    <small id="charlora-status" class="k2a-id-status charlora-status charlora-hint"></small>
                </div>
            </div>
        </div>`;

    if (options.before) {
        host.insertBefore(root, options.before);
    }
    else {
        host.appendChild(root);
    }

    const unavailable = root.querySelector('.k2a-id-unavailable');
    const main = root.querySelector('.k2a-id-main');
    const masterCheck = /** @type {HTMLInputElement} */ (root.querySelector('.charlora-master-check'));
    const summaryEl = root.querySelector('.k2a-id-summary');
    const entriesEl = root.querySelector('.k2a-id-entries');
    const pickerEl = root.querySelector('.k2a-id-picker');
    const bulkEl = root.querySelector('.k2a-id-bulk');

    // ------------------------------ summary ------------------------------

    function renderSummary(state) {
        const entries = Array.isArray(state.entries) ? state.entries : [];
        if (!entries.length) {
            show(summaryEl, false);
            summaryEl.innerHTML = '';
            return;
        }
        const identity = entries.filter((entry) => entry.persona_lock).length;
        const off = entries.filter((entry) => entry.enabled === false).length;
        const parts = [`<b>${entries.length}</b> LoRA${entries.length === 1 ? '' : 's'} assigned`];
        if (identity) parts.push(`<span class="k2a-id-sum-identity">${identity} identity</span>`);
        if (off) parts.push(`${off} not applied`);
        if (state.enabled === false) parts.push('<span class="k2a-id-sum-off">master switch off — none apply</span>');
        show(summaryEl, true);
        summaryEl.innerHTML = parts.join('<span class="k2a-id-sum-dot" aria-hidden="true">·</span>');
    }

    // ------------------------------ entry cards ------------------------------

    function headHtml(entry) {
        const chips = [];
        if (entry.persona_lock) {
            chips.push(`<span class="k2a-chip k2a-chip-identity" title="The image prompt names the character by this trigger keyword, never by the display name.">${glyph('lock')} identity</span>`);
        }
        if (entry.enabled === false) {
            chips.push('<span class="k2a-chip k2a-chip-off" title="This entry is not injected into the workflow.">not applied</span>');
        }
        if (!String(entry.path || '').trim()) {
            chips.push('<span class="k2a-chip k2a-chip-warn" title="Set a file path, or pick the LoRA from the library.">no file</span>');
        }
        else {
            if (entry.outsideRoots) {
                chips.push('<span class="k2a-chip k2a-chip-warn" title="The path is not inside a configured LoRA root — ComfyUI probably cannot find it.">outside roots</span>');
            }
            if (entry.inLibrary === false) {
                chips.push('<span class="k2a-chip k2a-chip-warn" title="This path is not in the LoRA library — the database and the picker will not offer it. Add it on the LoRA library board.">not in library</span>');
            }
        }
        return `<b class="k2a-id-card-name charlora-entry-name" title="${esc(entry.path || '')}">${esc(entry.displayName || '(no file)')}</b>${chips.join('')}`;
    }

    function entryCardHtml(entry, index) {
        const tone = [
            entry.persona_lock ? 'is-identity' : '',
            entry.enabled === false ? 'is-off' : '',
        ].filter(Boolean).join(' ');
        const weight = Number.isFinite(Number(entry.weight)) ? Number(entry.weight) : 1;
        return `
            <article class="k2a-id-card charlora-entry ${tone}" data-index="${index}">
                <div class="k2a-id-card-core">
                    <div class="k2a-id-card-head charlora-entry-head">${headHtml(entry)}</div>
                    <div class="k2a-id-card-file charlora-entry-file" title="The name ComfyUI's LoraLoader receives">${esc(entry.resolvedName || '(resolves to nothing)')}</div>
                    <label class="k2a-field">
                        <span>LoRA file path</span>
                        <input type="text" class="k2a-input charlora-path" data-index="${index}"
                            value="${esc(entry.path || '')}"
                            placeholder="C:\\ComfyUI\\models\\loras\\chars\\anna.safetensors">
                    </label>
                    <label class="k2a-field">
                        <span>Trigger keyword</span>
                        <input type="text" class="k2a-input charlora-keyword" data-index="${index}"
                            value="${esc(entry.keyword || '')}"
                            placeholder="how the image prompt refers to this LoRA">
                    </label>
                    <div class="k2a-id-strength">
                        <span class="k2a-eyebrow">Strength</span>
                        <input type="range" class="charlora-strength" data-index="${index}"
                            min="0" max="2" step="0.05" value="${weight}">
                        <span class="k2a-id-strength-value charlora-strength-value">${weight.toFixed(2)}</span>
                    </div>
                    <div class="k2a-id-toggles">
                        <label class="k2a-check k2a-check-switch" title="Inject this LoRA into every workflow for this character">
                            <input type="checkbox" class="charlora-on" data-index="${index}" ${entry.enabled !== false ? 'checked' : ''}>
                            <span class="k2a-check-ui" aria-hidden="true"></span>
                            <span>Applied</span>
                        </label>
                        <label class="k2a-check k2a-check-switch" title="Identity LoRA: the prompt-writing model and the image prompt must refer to the character by the trigger keyword, never by the display name.">
                            <input type="checkbox" class="charlora-lock" data-index="${index}" ${entry.persona_lock ? 'checked' : ''}>
                            <span class="k2a-check-ui" aria-hidden="true"></span>
                            <span>Identity LoRA</span>
                        </label>
                        <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm charlora-remove" data-index="${index}"
                            title="Remove from this character (the file on disk is untouched)">${glyph('trash')}<span>Remove</span></button>
                    </div>
                </div>
            </article>`;
    }

    function renderEntries(state) {
        const entries = Array.isArray(state.entries) ? state.entries : [];
        if (!entries.length) {
            entriesEl.innerHTML = `
                <div class="k2a-id-empty k2a-empty k2a-empty-sm">
                    <b>No LoRAs assigned yet.</b>
                </div>`;
            return;
        }
        entriesEl.innerHTML = entries.map(entryCardHtml).join('');
    }

    /**
     * Update everything that depends on entry state WITHOUT rebuilding the
     * inputs, so typing in the path/keyword boxes never loses focus.
     */
    function softSync() {
        const state = options.getState();
        renderSummary(state);
        const entries = Array.isArray(state.entries) ? state.entries : [];
        const cards = entriesEl.querySelectorAll('.k2a-id-card');
        entries.forEach((entry, index) => {
            const card = cards[index];
            if (!card) return;
            const head = card.querySelector('.k2a-id-card-head');
            if (head) head.innerHTML = headHtml(entry);
            const file = card.querySelector('.k2a-id-card-file');
            if (file) {
                file.textContent = entry.resolvedName || '(resolves to nothing)';
                file.title = 'The name ComfyUI\u2019s LoraLoader receives';
            }
            const name = card.querySelector('.k2a-id-card-name');
            if (name) {
                name.textContent = entry.displayName || '(no file)';
                name.title = entry.path || '';
            }
            card.classList.toggle('is-identity', Boolean(entry.persona_lock));
        });
    }

    // ------------------------------ library picker ------------------------------

    let pickerBuilt = false;

    function buildPicker() {
        pickerEl.innerHTML = `
            <div class="k2a-id-picker-head">
                <span class="k2a-id-picker-title"><span class="k2a-eyebrow">LoRA library</span><b>Choose a LoRA</b></span>
                <button type="button" class="k2a-btn k2a-btn-quiet k2a-btn-sm" data-act="open-board"
                    title="Open the LoRA library board to scan the disk or add group tags">${glyph('books')}<span>Library board…</span></button>
            </div>
            <div class="k2a-id-picker-filters">
                <label class="k2a-search">
                    <span class="k2a-search-icon">${glyph('search')}</span>
                    <input type="text" class="k2a-input charlora-picker-query" placeholder="Search name, keyword, tag…">
                </label>
                <select class="k2a-select charlora-picker-group">
                    <option value="">All groups</option>
                </select>
            </div>
            <div class="k2a-id-picker-results"></div>`;
        pickerBuilt = true;
        const queryInput = /** @type {HTMLInputElement} */ (pickerEl.querySelector('.charlora-picker-query'));
        queryInput.value = ui.query;
    }

    /** Library rows matching the picker's query + group filter, Identity first. */
    function pickerMatches(state) {
        const library = (Array.isArray(state.library) ? state.library : []).filter((entry) => entry && entry.enabled !== false);
        const group = ui.group.trim().toLowerCase();
        const query = ui.query.trim().toLowerCase();
        const assigned = new Set(
            (Array.isArray(state.entries) ? state.entries : [])
                .map((entry) => String(entry.path || '').replace(/[\\/]+/g, '/').toLowerCase())
                .filter(Boolean),
        );
        const matched = library.filter((entry) => {
            if (group && !groupsOf(entry).some((g) => g.toLowerCase() === group)) return false;
            if (!query) return true;
            const haystack = [
                entry.name,
                ...groupsOf(entry),
                ...(Array.isArray(entry.categories) ? entry.categories : []),
                entry.when,
                entry.what,
                ...resolveKeywords(entry).keywords,
            ].join(' ').toLowerCase();
            return haystack.includes(query);
        });
        matched.sort((a, b) => {
            const ia = hasIdentityGroup(a) ? 0 : 1;
            const ib = hasIdentityGroup(b) ? 0 : 1;
            if (ia !== ib) return ia - ib;
            return String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase());
        });
        return matched.map((entry) => ({
            entry,
            alreadyAssigned: assigned.has(String(entry.path || '').replace(/[\\/]+/g, '/').toLowerCase()),
        }));
    }

    function renderPickerResults(state) {
        const results = pickerEl.querySelector('.k2a-id-picker-results');
        if (!results) return;
        const groupSelect = /** @type {HTMLSelectElement} */ (pickerEl.querySelector('.charlora-picker-group'));
        if (groupSelect) {
            const groups = libraryGroups(state.library);
            const keep = ui.group;
            groupSelect.innerHTML = '<option value="">All groups</option>'
                + groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
            groupSelect.value = groups.some((g) => g === keep) ? keep : '';
            ui.group = groupSelect.value;
        }
        const matches = pickerMatches(state);
        if (!matches.length) {
            results.innerHTML = '<div class="k2a-empty k2a-empty-sm"><b>Nothing matches.</b></div>';
            return;
        }
        results.innerHTML = matches.map(({ entry, alreadyAssigned }) => {
            const keywords = resolveKeywords(entry).keywords;
            const groupChips = groupsOf(entry)
                .map((g) => `<span class="k2a-chip${g.toLowerCase() === 'identity' ? ' k2a-chip-identity' : ''}">${esc(g)}</span>`)
                .join('');
            return `
                <div class="k2a-id-pick-row" data-lib="${esc(entry.id)}">
                    <div class="k2a-id-pick-copy">
                        <div class="k2a-id-pick-name"><b>${esc(entry.name || '(unnamed)')}</b>${groupChips}
                          ${alreadyAssigned ? '<span class="k2a-chip k2a-chip-off" title="Already assigned to this character.">on this card</span>' : ''}</div>
                        <small class="k2a-id-pick-meta">${keywords.length ? `kw: ${esc(keywords.join(', '))}` : 'no keywords'}${Array.isArray(entry.categories) && entry.categories.length ? ` · tags: ${esc(entry.categories.join(', '))}` : ''}</small>
                    </div>
                    <button type="button" class="k2a-btn k2a-btn-primary k2a-btn-sm charlora-picker-add" data-lib="${esc(entry.id)}">Add</button>
                </div>`;
        }).join('');
    }

    function renderPicker(state) {
        show(pickerEl, ui.pickerOpen);
        if (!ui.pickerOpen) return;
        if (!pickerBuilt) buildPicker();
        renderPickerResults(state);
    }

    // ------------------------------ bulk add by name ------------------------------

    function renderBulk() {
        show(bulkEl, ui.bulkOpen);
        if (!ui.bulkOpen) return;
        bulkEl.innerHTML = `
            <div class="k2a-id-bulk-hint k2a-note">
                One LoRA per line: <code>name | trigger | weight | lock</code>. The name is matched
                against the LoRA library (a path or file name also works); trigger, weight and lock
                are optional. <code>lock</code> marks an identity LoRA — entries whose library tag
                list contains <b>Identity</b> get it automatically.
            </div>
            <textarea class="k2a-input charlora-bulk-text" rows="4"
                placeholder="anna_identity | anna_char | 0.8 | lock"></textarea>
            <div class="k2a-id-bulk-actions">
                <button type="button" class="k2a-btn k2a-btn-primary k2a-btn-sm" data-act="bulk-add">Add lines</button>
            </div>
            <small class="k2a-id-bulk-status charlora-bulk-status k2a-note">${esc(ui.bulkStatus)}</small>`;
        const textarea = /** @type {HTMLTextAreaElement} */ (bulkEl.querySelector('.charlora-bulk-text'));
        textarea.value = ui.bulkText || '';
    }

    // ------------------------------ render + events ------------------------------

    function render() {
        const state = options.getState();
        show(unavailable, !state.available);
        show(main, Boolean(state.available));
        if (!state.available) return;
        masterCheck.checked = state.enabled !== false;
        renderSummary(state);
        renderEntries(state);
        renderPicker(state);
        renderBulk();
    }

    masterCheck.addEventListener('change', () => {
        options.actions.setEnabled(masterCheck.checked);
        render();
    });

    root.addEventListener('input', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const index = Number(target.getAttribute('data-index'));
        if (!Number.isInteger(index)) return;
        if (target.classList.contains('charlora-keyword')) {
            options.actions.setEntry(index, { keyword: target.value });
            softSync();
        }
        else if (target.classList.contains('charlora-path')) {
            options.actions.setEntry(index, { path: target.value });
            softSync();
        }
        else if (target.classList.contains('charlora-strength')) {
            const value = Number(target.value);
            options.actions.setEntry(index, { weight: value });
            const holder = target.parentElement?.querySelector('.charlora-strength-value');
            if (holder) holder.textContent = value.toFixed(2);
        }
    });

    root.addEventListener('change', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const index = Number(target.getAttribute('data-index'));
        if (target.classList.contains('charlora-on') && Number.isInteger(index)) {
            options.actions.setEntry(index, { enabled: target.checked });
            render();
        }
        else if (target.classList.contains('charlora-lock') && Number.isInteger(index)) {
            options.actions.setEntry(index, { persona_lock: target.checked });
            render();
        }
    });

    root.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);

        const remove = target.closest('.charlora-remove');
        if (remove) {
            options.actions.removeEntry(Number(remove.getAttribute('data-index')));
            render();
            return;
        }

        const act = target.closest('[data-act]');
        if (act) {
            const name = act.getAttribute('data-act');
            if (name === 'library') {
                ui.pickerOpen = !ui.pickerOpen;
                render();
            }
            else if (name === 'bulk') {
                ui.bulkOpen = !ui.bulkOpen;
                render();
            }
            else if (name === 'manual') {
                options.actions.addManual();
                render();
            }
            else if (name === 'open-board') {
                options.actions.openLibraryBoard();
            }
            else if (name === 'bulk-add') {
                const textarea = /** @type {HTMLTextAreaElement} */ (bulkEl.querySelector('.charlora-bulk-text'));
                const text = String(textarea?.value ?? '');
                if (!text.trim()) {
                    ui.bulkStatus = 'Nothing to add — paste one LoRA line per LoRA.';
                    render();
                    return;
                }
                const result = options.actions.bulkAdd(text);
                const parts = [];
                parts.push(result.added
                    ? `Added ${result.added} entr${result.added === 1 ? 'y' : 'ies'}`
                    : 'Nothing added');
                if (result.skipped) parts.push(`${result.skipped} already on the card`);
                if (result.unresolved.length) {
                    parts.push(`unresolved: ${result.unresolved.join(', ')}`);
                }
                ui.bulkStatus = parts.join(' — ') + '.';
                render();
            }
            return;
        }

        const pickerAdd = target.closest('.charlora-picker-add');
        if (pickerAdd) {
            const id = pickerAdd.getAttribute('data-lib') || '';
            const state = options.getState();
            const libraryEntry = (state.library || []).find((entry) => String(entry?.id) === id);
            const statusEl = root.querySelector('.charlora-status');
            if (libraryEntry) {
                const result = options.actions.addFromLibrary(libraryEntry);
                if (statusEl) {
                    statusEl.textContent = result.skipped
                        ? 'Already assigned to this character.'
                        : `Added “${libraryEntry.name || 'LoRA'}”. Set its trigger keyword and Identity flag below.`;
                }
            }
            render();
        }
    });

    // Picker filters live inside the picker: keep their DOM (and focus) and
    // only refresh the results list.
    pickerEl.addEventListener('input', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (target.classList.contains('charlora-picker-query')) {
            ui.query = target.value;
            renderPickerResults(options.getState());
        }
    });
    pickerEl.addEventListener('change', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (target.classList.contains('charlora-picker-group')) {
            ui.group = target.value;
            renderPickerResults(options.getState());
        }
    });
    bulkEl.addEventListener('input', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (target.classList.contains('charlora-bulk-text')) {
            ui.bulkText = target.value;
        }
    });

    render();

    return {
        element: root,
        refresh: render,
    };
}
