/**
 * Settings contract for the Krea 2 panel.
 *
 * The extension ships with **no run configuration**: no endpoint, no workflow,
 * no model, no text encoder, no resolution, no step count, no sampler. Every
 * one of those is either supplied by the user or left exactly as the workflow
 * has it. The only values below are switches and prompt-budget numbers, which
 * are behaviour, not configuration.
 *
 * `missingConfig()` is the single place that decides what still has to be
 * chosen, so the panel and the generation path cannot disagree.
 */

/** @typedef {'url'|'workflow'|'short_side'|'long_side'|'clip_name'} ConfigKey */

/** Extension-settings key. */
export const SETTINGS_KEY = 'sillyatelier';
/** Pre-release key; read once and migrated onto SETTINGS_KEY. */
export const LEGACY_SETTINGS_KEY = 'krea2_gen';

/** Folder under user/images/ that receives generated pictures. */
export const IMAGE_DIR = 'SillyAtelier';
/** Pre-release folder name; migrated by the relay plugin's /migrate route. */
export const LEGACY_IMAGE_DIR = 'Krea2Gen';

export const EMPTY_SETTINGS = {
    // behaviour
    enabled: true,
    wand_visible: true,
    tool_call: false,
    pov_button: true,
    // The two "every reply" switches are exclusive (see auto.js): at most one
    // is ever true; turning one on turns the other off.
    pov_every_message: false,
    scenario_every_message: false,
    // Echo: draw N takes of the same prompt with different seeds in one
    // ComfyUI handoff, attach all of them, then hand the GPU back to the LLM.
    echo: false,
    echo_count: 3,
    edit_prompt: false,
    include_character: true,
    use_custom: false,
    instruction: '',
    refs_enabled: false,
    // Reference encoder node class on ComfyUI ('' = auto: first candidate that accepts images)
    refs_node: '',
    // Describe a new reference with a dedicated LLM pass (falls back to the
    // local template if the model fails or returns nothing).
    bake_llm: true,
    identity_llm: false,
    // Opt-in: send enable_thinking: false with the image-prompt writing rounds
    // (writer + curation) so reasoning-model backends answer directly instead
    // of spending tokens on thinking. Rides in custom_include_body — the ST
    // backend only forwards whitelisted body keys otherwise.
    no_think_rounds: false,
    // LoRA library (per-install curated list, disk-only entries) and the
    // optional tool-enabled curation round. See lora-library.js / lora-tools.js.
    lora_library: [],
    lora_curation: false,
    // which settings tab was last active (layout data lives in settings-tabs.js)
    settings_tab: 'general',
    // the Atelier shell: unified folio or docked side panel
    atelier_layout: 'unified',
    atelier_section: 'compose',
    atelier_floated: false,
    atelier_pos: null,
    // which margin the side panel docks into ('left' | 'right')
    atelier_side: 'right',
    // user-dragged panel size {width, height} or null for the default column
    atelier_size: null,
    // the Atelier skin: 'editorial' (paper folio), 'flow' (modern glass) or
    // 'adaptive' (colours derived from the active SillyTavern theme)
    atelier_skin: 'editorial',

    // prompt budget (not run configuration)
    context_count: 6,

    // run configuration — empty means "not chosen", never "use a default"
    url: '',
    swap_url: '',
    // handoff engine: '' = infer (a Basalt URL beside no llama-swap URL means
    // Basalt), otherwise 'llamaswap' or 'basalt' — see resolveEngine() in vram.js
    engine: '',
    basalt_url: '',
    basalt_model: '',
    basalt_key: '',
    // Generic backend trio for Strata/PolyStrata, vLLM, KoboldCpp (admin) and
    // a bare llama-server / ik_llama server; ignored for llama-swap and Basalt
    // unless their own fields are empty.
    engine_url: '',
    engine_model: '',
    engine_key: '',
    comfy_workflow: '',
    comfy_placeholders: [],
    model_name: '',
    clip_name: '',
    comfy_steps: 0,
    comfy_sampler: '',
    comfy_scheduler: '',
    comfy_flow: '',
    comfy_shift: 0,
    short_side: '',
    long_side: '',
    seed: '',
};

/**
 * Move the legacy settings store (`krea2_gen`) onto the current key
 * (`sillyatelier`) in place. Only the legacy key sits there: it is renamed.
 * Both present: keys the new store lacks are filled from the legacy one (new
 * wins on a collision) and the legacy key is dropped. No legacy key: no-op.
 * @param {Record<string, any>} root extension_settings object
 * @returns {boolean} true when the object was changed
 */
export function migrateLegacySettings(root) {
    if (!root || typeof root !== 'object') {
        return false;
    }
    const legacy = root[LEGACY_SETTINGS_KEY];
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
        return false;
    }
    const current = root[SETTINGS_KEY];
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
        root[SETTINGS_KEY] = legacy;
    }
    else {
        for (const [key, value] of Object.entries(legacy)) {
            if (!(key in current)) {
                current[key] = value;
            }
        }
    }
    delete root[LEGACY_SETTINGS_KEY];
    return true;
}

/**
 * A fresh settings object: arrays are new instances, so an in-place push can
 * never pollute the defaults for the next store created in this page session.
 */
export function freshSettings() {
    return {
        ...EMPTY_SETTINGS,
        lora_library: [],
        comfy_placeholders: [],
    };
}

/**
 * Should the image tool be registered with SillyTavern right now? Disabled
 * means disabled: the tool must not exist while the extension is off, even if
 * the tool switch itself is still on.
 * @param {{enabled?: boolean, toolCall?: boolean, up?: boolean}} state
 */
export function toolRegistrationWanted({ enabled = false, toolCall = false, up = false } = {}) {
    return enabled !== false && toolCall === true && up === true;
}

/** Keys whose empty value blocks generation, with the label the panel shows. */
export const REQUIRED_CHOICES = {
    url: 'ComfyUI URL',
    comfy_workflow: 'Workflow',
};

/**
 * @param {any} store extension_settings entry
 * @returns {string[]} human-readable gaps, empty when the panel can run
 */
export function missingConfig(store) {
    const gaps = [];
    for (const [key, label] of Object.entries(REQUIRED_CHOICES)) {
        if (!String(store?.[key] ?? '').trim()) {
            gaps.push(label);
        }
    }
    return gaps;
}

/**
 * Throw instead of guessing. The message names what to set.
 * @param {any} store
 */
export function requireConfig(store) {
    const gaps = missingConfig(store);
    if (gaps.length) {
        throw new Error(`SillyAtelier is not configured yet: set ${gaps.join(' and ')} in the panel.`);
    }
}

/**
 * A number the user typed, or null. Empty is null — never a default.
 * @param {any} value
 * @returns {number|null}
 */
export function optionalNumber(value) {
    if (value === '' || value === null || value === undefined) {
        return null;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * Optional string override: '' means "leave the workflow alone".
 * @param {any} value
 */
export function optionalText(value) {
    return String(value ?? '').trim();
}
