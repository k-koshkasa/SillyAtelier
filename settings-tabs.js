/**
 * Settings panel tab layout (pure data — no SillyTavern imports).
 *
 * The settings drawer grew past a screenful; it is split into tabs so each
 * page stays scannable. index.js renders the tab bar from SETTINGS_TABS and
 * places every control inside its tab's panel. The ids listed here are the
 * contract test/settings-tabs.test.mjs checks against the shipped index.js
 * HTML. The last active tab is remembered in state.settings_tab.
 */

/** @typedef {{ id: string, label: string, controls: string[] }} SettingsTab */

/** @type {SettingsTab[]} */
export const SETTINGS_TABS = [
    {
        id: 'general',
        label: 'General',
        controls: [
            'krea2_gen_skin',
            'krea2_gen_enabled',
            'krea2_gen_pov_button',
            'krea2_gen_toolcall',
            'krea2_gen_context',
            'krea2_gen_character',
            'krea2_gen_refs',
            'krea2_gen_bake_llm',
            'krea2_gen_edit',
            'krea2_gen_open_board',
            'krea2_gen_open_debug',
        ],
    },
    {
        id: 'prompt',
        label: 'Prompt',
        controls: ['krea2_gen_custom', 'krea2_gen_instruction', 'krea2_gen_reload'],
    },
    {
        id: 'lora',
        label: 'LoRA',
        controls: ['krea2_gen_loracuration', 'krea2_gen_identity_llm', 'krea2_gen_open_lora_board'],
    },
    {
        id: 'backend',
        label: 'Backends',
        controls: [
            'krea2_gen_engine',
            'krea2_gen_swap_url',
            'krea2_gen_basalt_url',
            'krea2_gen_basalt_model',
            'krea2_gen_basalt_key',
            'krea2_gen_engine_url',
            'krea2_gen_engine_model',
            'krea2_gen_engine_key',
        ],
    },
    {
        id: 'comfy',
        label: 'ComfyUI',
        controls: [
            'krea2_gen_url',
            'krea2_gen_workflow_select',
            'krea2_gen_clip_select',
            'krea2_gen_model_select',
            'krea2_gen_refs_node',
            'krea2_gen_refresh_lists',
        ],
    },
    {
        id: 'sampling',
        label: 'Sampling',
        controls: [
            'krea2_gen_short_side',
            'krea2_gen_long_side',
            'krea2_gen_seed',
            'krea2_gen_steps_select',
            'krea2_gen_sampler_select',
            'krea2_gen_scheduler_select',
            'krea2_gen_flow_select',
            'krea2_gen_shift',
        ],
    },
];

/** The tab shown when nothing is remembered (or the memory is stale). */
export function defaultTab() {
    return SETTINGS_TABS[0].id;
}