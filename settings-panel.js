/**
 * settings-panel.js — the full Atelier Settings folio (markup only).
 *
 * Pure module: no SillyTavern imports, so Node tests can import it and the UI
 * harness can render the real panel. index.js inserts this markup into the
 * Atelier's Settings section and binds every control id exactly as before.
 * SETTINGS_TABS remains the single source of truth for the tab layout.
 */
import { glyph } from './glyphs.js';
import { SETTINGS_TABS } from './settings-tabs.js';

/** @param {any} value */
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * A toggle-card row with a paper switch.
 * @param {{id:string,label:string,desc?:string,title?:string}} input
 */
function toggleRow({ id, label, desc = '', title = '' }) {
    return `
        <label class="k2a-toggle-card"${title ? ` title="${esc(title)}"` : ''}>
            <span class="k2a-toggle-copy">
                <b>${esc(label)}</b>
                ${desc ? `<small>${esc(desc)}</small>` : ''}
            </span>
            <span class="k2a-check k2a-check-switch">
                <input id="${id}" type="checkbox" />
                <span class="k2a-check-ui" aria-hidden="true"></span>
            </span>
        </label>`;
}

/**
 * @param {{id:string,label:string,em?:string,value:any,type?:string,min?:number,max?:number,step?:number,placeholder?:string,autocomplete?:string}} input
 */
function inputField({ id, label, em = '', value = '', type = 'text', min, max, step, placeholder = '', autocomplete = '' }) {
    const attrs = [
        `id="${id}"`,
        `class="k2a-input"`,
        `type="${type}"`,
        `value="${esc(value)}"`,
        Number.isFinite(min) ? `min="${min}"` : '',
        Number.isFinite(max) ? `max="${max}"` : '',
        Number.isFinite(step) ? `step="${step}"` : '',
        placeholder ? `placeholder="${esc(placeholder)}"` : '',
        autocomplete ? `autocomplete="${esc(autocomplete)}"` : '',
    ].filter(Boolean).join(' ');
    return `
        <label class="k2a-field">
            <span>${esc(label)}${em ? ` <em>${esc(em)}</em>` : ''}</span>
            <input ${attrs} />
        </label>`;
}

/**
 * @param {{id:string,label:string,em?:string,options:Array<{value:string,label:string,group?:string}>,value?:string}} input
 *   Options may carry `group`: consecutive options with the same group render
 *   inside one <optgroup label="...">.
 */
function selectField({ id, label, em = '', options, value = '' }) {
    const parts = [];
    let openGroup = null;
    for (const o of options) {
        const group = o.group ?? null;
        if (group !== openGroup) {
            if (openGroup !== null) {
                parts.push('</optgroup>');
            }
            if (group) {
                parts.push(`<optgroup label="${esc(group)}">`);
            }
            openGroup = group;
        }
        parts.push(`<option value="${esc(o.value)}"${o.value === value ? ' selected' : ''}>${esc(o.label)}</option>`);
    }
    if (openGroup !== null) {
        parts.push('</optgroup>');
    }
    const opts = parts.join('');
    return `
        <label class="k2a-field">
            <span>${esc(label)}${em ? ` <em>${esc(em)}</em>` : ''}</span>
            <select id="${id}" class="k2a-select">${opts}</select>
        </label>`;
}

/**
 * @param {any} state the extension settings store (or a stub with the same keys)
 * @returns {string} the full settings folio markup (no outer drawer)
 */
export function settingsPanelHtml(state = {}) {
    const skin = ['flow', 'adaptive'].includes(state.atelier_skin) ? state.atelier_skin : 'editorial';
    const tabs = SETTINGS_TABS.map((tab, index) => `
        <button type="button" class="k2a-tab${index === 0 ? ' is-active' : ''}" data-k2tab="${tab.id}"
                role="tab" aria-selected="${index === 0 ? 'true' : 'false'}">${esc(tab.label)}</button>`).join('');

    return `
      <section class="k2a-settings">
        <header class="k2a-settings-head k2a-rise">
          <h2 class="k2a-display k2a-display-sm">Settings</h2>
        </header>

        <div id="krea2_gen_settings_tabs" class="k2a-tabs" role="tablist" aria-label="Settings sections">${tabs}</div>

        <div class="k2a-tabpanel is-active" data-k2tabpanel="general" role="tabpanel">
          <div class="k2a-card k2a-rise" style="--i:1">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Interface</span><span class="k2a-card-index">01</span></div>
              <label class="k2a-field">
                <span>Interface skin</span>
                <select id="krea2_gen_skin" class="k2a-select">
                  <option value="editorial"${skin === 'editorial' ? ' selected' : ''}>Editorial — warm paper folio</option>
                  <option value="flow"${skin === 'flow' ? ' selected' : ''}>Flow — modern glass</option>
                  <option value="adaptive"${skin === 'adaptive' ? ' selected' : ''}>Adaptive — colours from your theme</option>
                </select>
              </label>
            </div>
          </div>
          <div class="k2a-card k2a-rise" style="--i:2">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Behaviour</span><span class="k2a-card-index">02</span></div>
              <div class="k2a-toggle-list">
                ${toggleRow({ id: 'krea2_gen_enabled', label: 'Enabled', desc: 'Show SillyAtelier in the wand menu and accept generation requests.' })}
                ${toggleRow({ id: 'krea2_gen_pov_button', label: 'POV shortcut in the last message’s actions', desc: 'Add a camera button to the last message for a first-person drawing.' })}
                ${toggleRow({ id: 'krea2_gen_toolcall', label: 'Let the model request images itself', desc: 'Register a tool call that queues a picture behind the reply.' })}
                <div class="k2a-settings-grid">
                  ${inputField({ id: 'krea2_gen_context', label: 'Context messages', em: 'the newest counts as one', value: state.context_count, type: 'number', min: 0, max: 50 })}
                </div>
                ${toggleRow({ id: 'krea2_gen_character', label: 'Include character sheet', desc: 'Send the character card’s description to the prompt writer.' })}
                ${toggleRow({ id: 'krea2_gen_refs', label: 'Use this chat’s reference board', desc: 'Send pinned and matching references with the prompt.' })}
                ${toggleRow({ id: 'krea2_gen_bake_llm', label: 'Describe references with the LLM', desc: 'Ask the chat model to describe new references; falls back to a local template.' })}
                ${toggleRow({ id: 'krea2_gen_edit', label: 'Review prompt before sending', desc: 'Open the prompt in an edit popup before ComfyUI receives it.' })}
              </div>
            </div>
          </div>
          <div class="k2a-card k2a-rise" style="--i:3">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">More</span><span class="k2a-card-index">03</span></div>
              <div class="k2a-settings-actions">
                <button type="button" id="krea2_gen_open_board" class="k2a-btn k2a-btn-outline k2a-btn-sm">${glyph('archive')}<span>All references…</span></button>
                <button type="button" id="krea2_gen_open_debug" class="k2a-btn k2a-btn-outline k2a-btn-sm">${glyph('braces')}<span>Debug log…</span></button>
              </div>
            </div>
          </div>
        </div>

        <div class="k2a-tabpanel" data-k2tabpanel="prompt" role="tabpanel">
          <div class="k2a-card k2a-rise">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Prompt</span><span class="k2a-card-index">01</span></div>
              <div class="k2a-toggle-list">
                ${toggleRow({ id: 'krea2_gen_custom', label: 'Use custom instruction', desc: 'Replace the shipped sillyatelier.txt system preset with your own text below.' })}
              </div>
              <label class="k2a-field">
                <span>System instruction <em>loaded from sillyatelier.txt</em></span>
                <textarea id="krea2_gen_instruction" class="k2a-input k2a-textarea-tall" rows="8" placeholder="(loaded from sillyatelier.txt)"></textarea>
              </label>
              <div class="k2a-settings-actions">
                <button type="button" id="krea2_gen_reload" class="k2a-btn k2a-btn-outline k2a-btn-sm">${glyph('refresh')}<span>Reload sillyatelier.txt</span></button>
              </div>
            </div>
          </div>
        </div>

        <div class="k2a-tabpanel" data-k2tabpanel="lora" role="tabpanel">
          <div class="k2a-card k2a-rise">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">LoRA</span><span class="k2a-card-index">01</span></div>
              <div class="k2a-toggle-list">
                ${toggleRow({
                    id: 'krea2_gen_loracuration',
                    label: 'LoRA curation round',
                    desc: 'One extra LLM call before each picture lets the model pick LoRAs from the library.',
                    title: 'Before each picture, a separate tool-enabled LLM round may inspect the LoRA library (SillyAtelierListLoras) and pick LoRAs. Costs one extra completion; without it the writer still sees the library index and answers with a LoRAs segment.',
                })}
                ${toggleRow({
                    id: 'krea2_gen_identity_llm',
                    label: 'Tell the writer model the LoRA identity tokens',
                    desc: 'Off: character names are rewritten to the trigger token after writing. On: the model is told to use the token itself.',
                    title: 'Off (default): the writer model is not told about LoRA tokens; every mention of the character’s name is rewritten to the token after the prompt is written. On: the model is also instructed to use the token itself.',
                })}
              </div>
              <div class="k2a-settings-actions">
                <button type="button" id="krea2_gen_open_lora_board" class="k2a-btn k2a-btn-outline k2a-btn-sm"
                        title="Curate the LoRA library: scan the ComfyUI disk, write WHEN lines, set tunable MIN/MAX, draft WHENs from persisted descriptions">${glyph('books')}<span>LoRA library…</span></button>
              </div>
            </div>
          </div>
          <div class="k2a-card k2a-rise" style="--i:2">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Character LoRA</span><span class="k2a-card-index">02</span></div>
              <div id="charlora-settings-slot"></div>
            </div>
          </div>
        </div>

        <div class="k2a-tabpanel" data-k2tabpanel="backend" role="tabpanel">
          <div class="k2a-card k2a-rise">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">LLM handoff</span><span class="k2a-card-index">01</span></div>
              <div class="k2a-settings-grid">
                ${selectField({
                    id: 'krea2_gen_engine',
                    label: 'LLM handoff engine',
                    value: String(state.engine || ''),
                    options: [
                        { value: '', label: 'Auto (a lone Basalt URL = Basalt, else llama-swap)' },
                        { value: 'llamaswap', label: 'llama-swap → llama.cpp (tested)' },
                        { value: 'basalt', label: 'Basalt (direct or behind llama-swap) (tested)' },
                        { value: 'strata', label: 'Strata / PolyStrata (untested)', group: 'Potentially compatible — untested' },
                        { value: 'vllm', label: 'vLLM (untested)', group: 'Potentially compatible — untested' },
                        { value: 'koboldcpp', label: 'KoboldCpp admin (untested)', group: 'Potentially compatible — untested' },
                        { value: 'llamaserver', label: 'llama-server / ik_llama direct (untested)', group: 'Potentially compatible — untested' },
                    ],
                })}
                ${inputField({ id: 'krea2_gen_swap_url', label: 'llama-swap URL', em: 'empty = no llama-swap handoff', value: state.swap_url })}
                ${inputField({ id: 'krea2_gen_basalt_url', label: 'Basalt URL', em: 'empty = no Basalt handoff', value: state.basalt_url })}
                ${inputField({ id: 'krea2_gen_basalt_model', label: 'Basalt model', em: 'empty = the loaded one', value: state.basalt_model, title: 'Empty: every model Basalt reports as loaded' })}
                ${inputField({ id: 'krea2_gen_basalt_key', label: 'Basalt API key', em: 'empty = none', value: state.basalt_key, type: 'password', autocomplete: 'off' })}
              </div>
            </div>
          </div>
          <div class="k2a-card k2a-rise" style="--i:2">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Generic backend — untested engines</span><span class="k2a-card-index">02</span></div>
              <div class="k2a-settings-grid">
                ${inputField({ id: 'krea2_gen_engine_url', label: 'Backend URL', em: 'Strata / vLLM / KoboldCpp / llama-server (not verified)', value: state.engine_url })}
                ${inputField({ id: 'krea2_gen_engine_model', label: 'Backend model', em: 'empty = the loaded one', value: state.engine_model })}
                ${inputField({ id: 'krea2_gen_engine_key', label: 'Backend key / KoboldCpp admin password', em: 'empty = none', value: state.engine_key, type: 'password', autocomplete: 'off' })}
              </div>
            </div>
          </div>
        </div>

        <div class="k2a-tabpanel" data-k2tabpanel="comfy" role="tabpanel">
          <div class="k2a-card k2a-rise">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">ComfyUI</span><span class="k2a-card-index">01</span></div>
              <div class="k2a-settings-grid">
                ${inputField({ id: 'krea2_gen_url', label: 'ComfyUI URL', value: state.url, placeholder: 'http://host:port' })}
                ${selectField({ id: 'krea2_gen_workflow_select', label: 'Workflow', em: 'ST saved workflows', options: [{ value: '', label: '(none loaded)' }], value: state.comfy_workflow })}
                ${selectField({ id: 'krea2_gen_clip_select', label: 'Text encoder override', em: 'empty = workflow’s encoder', options: [{ value: '', label: '(leave the workflow’s encoder)' }], value: state.clip_name })}
                ${selectField({ id: 'krea2_gen_model_select', label: 'Diffusion model override', em: 'empty = workflow’s model', options: [{ value: '', label: 'Default (workflow file)' }], value: state.model_name })}
                ${inputField({ id: 'krea2_gen_refs_node', label: 'Reference encoder node', em: 'empty = auto-detect', value: state.refs_node, placeholder: 'auto' })}
              </div>
              <div class="k2a-settings-actions">
                <button type="button" id="krea2_gen_refresh_lists" class="k2a-btn k2a-btn-outline k2a-btn-sm">${glyph('refresh')}<span>Refresh workflow + model lists</span></button>
              </div>
            </div>
          </div>
        </div>

        <div class="k2a-tabpanel" data-k2tabpanel="sampling" role="tabpanel">
          <div class="k2a-card k2a-rise">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Canvas</span><span class="k2a-card-index">01</span></div>
              <div class="k2a-settings-grid k2a-settings-grid-3">
                ${inputField({ id: 'krea2_gen_short_side', label: 'Short side (px)', value: state.short_side, type: 'number', min: 256, max: 2048, placeholder: 'workflow value' })}
                ${inputField({ id: 'krea2_gen_long_side', label: 'Long side (px)', value: state.long_side, type: 'number', min: 256, max: 2048, placeholder: 'workflow value' })}
                ${inputField({ id: 'krea2_gen_seed', label: 'Seed', em: 'empty or -1 = random', value: state.seed, type: 'number', min: -1, placeholder: 'random' })}
              </div>
            </div>
          </div>
          <div class="k2a-card k2a-rise" style="--i:2">
            <div class="k2a-card-core">
              <div class="k2a-card-head"><span class="k2a-eyebrow">Sampling</span><span class="k2a-card-index">02</span></div>
              <div class="k2a-settings-grid">
                <label class="k2a-field">
                    <span id="krea2_gen_steps_label">Steps</span>
                    <select id="krea2_gen_steps_select" class="k2a-select"><option value="">Workflow value</option></select>
                </label>
                <label class="k2a-field">
                    <span id="krea2_gen_sampler_label">Sampler</span>
                    <select id="krea2_gen_sampler_select" class="k2a-select"><option value="">Workflow value</option></select>
                </label>
                <label class="k2a-field">
                    <span id="krea2_gen_scheduler_label">Scheduler</span>
                    <select id="krea2_gen_scheduler_select" class="k2a-select"><option value="">Workflow value</option></select>
                </label>
                <label class="k2a-field">
                    <span id="krea2_gen_flow_label">Flow mode</span>
                    <select id="krea2_gen_flow_select" class="k2a-select"><option value="">Workflow value</option></select>
                </label>
                <label class="k2a-field">
                    <span id="krea2_gen_shift_label">Flow shift</span>
                    <input id="krea2_gen_shift" class="k2a-input" type="number" min="0" max="100" step="0.01" value="${esc(state.comfy_shift || '')}" placeholder="workflow value" />
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>`;
}

export { SETTINGS_TABS };
