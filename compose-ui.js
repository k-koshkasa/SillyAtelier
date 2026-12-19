/**
 * compose-ui.js — the Atelier's Compose section (the old wand menu, reborn).
 *
 * Pure DOM, no SillyTavern imports: the caller (index.js) injects the
 * generation, toggle and navigation handlers. Clicking a recipe draws that
 * picture and leaves the Atelier open; only × / Escape dismiss the window.
 */
import { glyph } from './glyphs.js';
import { MODE_LABELS } from './prompt.js';

/** @type {Record<number, {icon:string, desc:string, tone?:string}>} */
export const MODE_META = {
    0: { icon: 'portrait', desc: 'The character as this chat has built them.' },
    1: { icon: 'user', desc: 'Your persona, as this chat has built you.' },
    2: { icon: 'stage', desc: 'The current scene, with everyone in it.' },
    3: { icon: 'quote', desc: 'The last reply, taken literally.' },
    4: { icon: 'message', desc: 'The moment the last reply describes.' },
    5: { icon: 'face', desc: 'Head and shoulders, closely framed.' },
    7: { icon: 'horizon', desc: 'The place alone, no people in frame.' },
    8: { icon: 'eye', desc: 'Through your eyes, at your height.', tone: 'feature' },
};

const CAST_KEYS = [0, 1, 2];
const MESSAGE_KEYS = [3, 4, 5, 7, 8];

const MODE_TONE = {
    0: 'sage',
    1: 'slate',
    2: 'ochre',
    3: 'plum',
    4: 'slate',
    5: 'rose',
    7: 'ochre',
    8: 'sage',
};

/** @param {string} key @param {boolean} [wide] */
function recipeCard(key, wide = false) {
    const num = Number(key);
    const label = MODE_LABELS[num] ?? `Mode ${key}`;
    const meta = MODE_META[num] ?? { icon: 'frames', desc: '' };
    return `
        <button type="button" class="k2a-recipe${wide ? ' is-wide' : ''}" data-value="${key}"
                data-tone="${MODE_TONE[num] || 'slate'}" title="${label}">
            <span class="k2a-recipe-icon">${glyph(meta.icon)}</span>
            <span class="k2a-recipe-copy">
                <b class="k2a-recipe-label">${label}</b>
                <span class="k2a-recipe-desc">${meta.desc}</span>
            </span>
            <span class="k2a-recipe-go">${glyph('arrow-ne')}</span>
        </button>`;
}

/**
 * @param {{
 *   host: HTMLElement,
 *   getFlags?: () => {pov: boolean, scenario: boolean, echo: boolean, echoCount?: number, noThink: boolean},
 *   isBusy?: () => boolean,
 *   onCancel?: () => void,
 *   onGenerate: (mode: number|string, text: string) => void,
 *   onEmptyFree?: () => void,
 *   onTogglePov: () => void,
 *   onToggleScenario: () => void,
 *   onToggleEcho: () => void,
 *   onEchoCount?: (count: number) => void,
 *   onToggleNoThink: () => void,
 *   onOpenSection: (id: string) => void,
 * }} options
 */
export function createComposePanel(options) {
    const { host } = options;
    if (!host) {
        throw new Error('createComposePanel: a host element is required');
    }
    host.innerHTML = `
        <div class="k2a-compose">
            <header class="k2a-hero k2a-rise">
                <h2 class="k2a-display">What shall we draw?</h2>
                <div id="krea2_gen_free_row" class="k2a-composer">
                    <label class="k2a-composer-field">
                        <span class="k2a-sr">Describe the picture</span>
                        <input id="krea2_gen_free_input" class="k2a-input k2a-composer-input"
                               placeholder="A rain-soaked street at dusk, warm window light…" autocomplete="off" />
                    </label>
                    <button type="button" class="k2a-btn k2a-btn-primary k2a-draw" data-value="free"
                            title="Draw the description above">
                        <span class="k2a-btn-label">Draw</span>
                        <span class="k2a-btn-orb">${glyph('arrow-ne')}</span>
                    </button>
                </div>
            </header>

            <section class="k2a-block k2a-rise" style="--i:1" aria-labelledby="k2a-recipes-cast">
                <div class="k2a-block-head">
                    <span class="k2a-eyebrow" id="k2a-recipes-cast">Cast &amp; scene</span>
                    <span class="k2a-rule" aria-hidden="true"></span>
                </div>
                <div class="k2a-recipe-grid">
                    ${CAST_KEYS.map((key) => recipeCard(String(key))).join('')}
                </div>
            </section>

            <section class="k2a-block k2a-rise" style="--i:2" aria-labelledby="k2a-recipes-message">
                <div class="k2a-block-head">
                    <span class="k2a-eyebrow" id="k2a-recipes-message">From the conversation</span>
                    <span class="k2a-rule" aria-hidden="true"></span>
                </div>
                <div class="k2a-recipe-grid k2a-recipe-grid-wide">
                    ${MESSAGE_KEYS.map((key) => recipeCard(String(key), key === 8)).join('')}
                </div>
            </section>

            <section class="k2a-block k2a-rise" style="--i:3" aria-labelledby="k2a-chat-tools">
                <div class="k2a-block-head">
                    <span class="k2a-eyebrow" id="k2a-chat-tools">This chat</span>
                    <span class="k2a-rule" aria-hidden="true"></span>
                </div>
                <div class="k2a-chat-grid">
                    <button type="button" id="krea2_gen_pov_every" class="k2a-switchrow"
                            role="switch" aria-checked="false"
                            title="Draw every new reply as a first-person POV of that message">
                        <span class="k2a-switchrow-icon">${glyph('eye')}</span>
                        <span class="k2a-switchrow-copy">
                            <b>POV every reply</b>
                        </span>
                        <span class="k2a-switchrow-end">
                            <b class="k2a-toggle-state">off</b>
                            <span class="k2a-switch" aria-hidden="true"></span>
                        </span>
                    </button>
                    <button type="button" id="krea2_gen_scenario_every" class="k2a-switchrow"
                            role="switch" aria-checked="false"
                            title="Draw every new reply as its scenario">
                        <span class="k2a-switchrow-icon">${glyph('stage')}</span>
                        <span class="k2a-switchrow-copy">
                            <b>Scenario every reply</b>
                        </span>
                        <span class="k2a-switchrow-end">
                            <b class="k2a-toggle-state">off</b>
                            <span class="k2a-switch" aria-hidden="true"></span>
                        </span>
                    </button>
                    <div class="k2a-echo-block">
                        <button type="button" id="krea2_gen_echo" class="k2a-switchrow"
                                role="switch" aria-checked="false"
                                title="Draw several takes of the same prompt with different seeds — all attached before the GPU goes back to the chat LLM">
                            <span class="k2a-switchrow-icon">${glyph('frames')}</span>
                            <span class="k2a-switchrow-copy">
                                <b>Echo</b>
                            </span>
                            <span class="k2a-switchrow-end">
                                <b class="k2a-toggle-state">off</b>
                                <span class="k2a-switch" aria-hidden="true"></span>
                            </span>
                        </button>
                        <label class="k2a-echo-count" for="krea2_gen_echo_count" title="How many pictures Echo draws per request">
                            <span>Echo takes</span>
                            <input id="krea2_gen_echo_count" class="k2a-input k2a-echo-input"
                                   type="number" min="1" max="99" step="1" value="3" />
                        </label>
                    </div>
                    <button type="button" id="krea2_gen_no_think" class="k2a-switchrow"
                            role="switch" aria-checked="false"
                            title="Send enable_thinking: false with the image-prompt writing rounds">
                        <span class="k2a-switchrow-icon">${glyph('sparkle')}</span>
                        <span class="k2a-switchrow-copy">
                            <b>No-thinking image rounds</b>
                        </span>
                        <span class="k2a-switchrow-end">
                            <b class="k2a-toggle-state">off</b>
                            <span class="k2a-switch" aria-hidden="true"></span>
                        </span>
                    </button>
                    <button type="button" id="krea2_gen_refs_row" class="k2a-linkrow"
                            title="Open this chat's reference board: draw a location or outfit, or force one into the next picture">
                        <span class="k2a-linkrow-icon">${glyph('frames')}</span>
                        <span class="k2a-linkrow-copy">
                            <b>Reference board</b>
                        </span>
                        <span class="k2a-linkrow-go">${glyph('chevron-right')}</span>
                    </button>
                    <button type="button" id="krea2_gen_debug_row" class="k2a-linkrow"
                            title="Every call this extension makes, with its payload">
                        <span class="k2a-linkrow-icon">${glyph('braces')}</span>
                        <span class="k2a-linkrow-copy">
                            <b>Debug log</b>
                        </span>
                        <span class="k2a-linkrow-go">${glyph('chevron-right')}</span>
                    </button>
                </div>
            </section>

            <footer class="k2a-compose-foot k2a-rise" style="--i:4">
                <div id="krea2_gen_status" class="k2a-status" data-phase="idle" role="status" aria-live="polite"></div>
                <button type="button" id="krea2_gen_cancel" class="k2a-btn k2a-btn-outline k2a-btn-sm" hidden
                        title="Cancel the picture that is being made">Cancel</button>
            </footer>
        </div>`;

    const root = host.firstElementChild;
    const freeInput = /** @type {HTMLInputElement|null} */ (root.querySelector('#krea2_gen_free_input'));
    const povRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_pov_every'));
    const scenarioRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_scenario_every'));
    const echoRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_echo'));
    const echoCountInput = /** @type {HTMLInputElement|null} */ (root.querySelector('#krea2_gen_echo_count'));
    const noThinkRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_no_think'));
    const refsRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_refs_row'));
    const debugRow = /** @type {HTMLElement} */ (root.querySelector('#krea2_gen_debug_row'));
    const cancelBtn = /** @type {HTMLButtonElement|null} */ (root.querySelector('#krea2_gen_cancel'));

    function paint() {
        const flags = options.getFlags?.() ?? { pov: false, scenario: false, echo: false, echoCount: 3, noThink: false };
        if (cancelBtn) {
            cancelBtn.hidden = !(options.isBusy?.() ?? false);
        }
        if (echoCountInput && document.activeElement !== echoCountInput) {
            const count = Number(flags.echoCount);
            echoCountInput.value = String(Number.isFinite(count) && count >= 1 ? Math.trunc(count) : 3);
        }
        paintSwitch(povRow, Boolean(flags.pov), 'Every new reply is drawn from your own eyes. Click to stop.',
            'Draw every new reply as a first-person POV of that message.');
        paintSwitch(scenarioRow, Boolean(flags.scenario), 'Every new reply is drawn as its scenario. Click to stop.',
            'Draw every new reply as the scenario of that message (exclusive with POV every reply).');
        paintSwitch(echoRow, Boolean(flags.echo),
            `Echo: each draw makes ${Number(flags.echoCount) >= 1 ? Math.trunc(Number(flags.echoCount)) : 3} takes with different seeds and attaches all of them. Click to make single pictures again.`,
            'Draw several takes of the same prompt with different seeds, back to back, in one ComfyUI handoff — all attached before the GPU goes back to the chat LLM.');
        paintSwitch(noThinkRow, Boolean(flags.noThink),
            'Image-prompt rounds send enable_thinking: false. Click to let the model think.',
            'Send enable_thinking: false with the image-prompt writing rounds — reasoning backends answer directly.');
    }

    /**
     * @param {HTMLElement} row
     * @param {boolean} on
     * @param {string} onTitle
     * @param {string} offTitle
     */
    function paintSwitch(row, on, onTitle, offTitle) {
        row.classList.toggle('is-on', on);
        row.setAttribute('aria-checked', on ? 'true' : 'false');
        const state = row.querySelector('.k2a-toggle-state');
        if (state) {
            state.textContent = on ? 'on' : 'off';
        }
        row.title = on ? onTitle : offTitle;
    }

    root.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        const row = target.closest('[data-value]');
        if (row) {
            event.preventDefault();
            event.stopPropagation();
            const value = String(row.getAttribute('data-value'));
            if (value === 'free') {
                const text = String(freeInput?.value ?? '').trim();
                if (!text) {
                    options.onEmptyFree?.();
                    return;
                }
                options.onGenerate(11, text);
                return;
            }
            options.onGenerate(Number(value), '');
            return;
        }
        if (target.closest('#krea2_gen_pov_every')) {
            event.preventDefault();
            options.onTogglePov();
            paint();
            return;
        }
        if (target.closest('#krea2_gen_scenario_every')) {
            event.preventDefault();
            options.onToggleScenario();
            paint();
            return;
        }
        if (target.closest('#krea2_gen_echo')) {
            event.preventDefault();
            options.onToggleEcho();
            paint();
            return;
        }
        if (target.closest('#krea2_gen_no_think')) {
            event.preventDefault();
            options.onToggleNoThink();
            paint();
            return;
        }
        if (target.closest('#krea2_gen_cancel')) {
            event.preventDefault();
            options.onCancel?.();
            paint();
            return;
        }
        if (target.closest('#krea2_gen_refs_row')) {
            event.preventDefault();
            options.onOpenSection('references');
            return;
        }
        if (target.closest('#krea2_gen_debug_row')) {
            event.preventDefault();
            options.onOpenSection('debug');
        }
    });

    freeInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            const text = freeInput.value.trim();
            if (!text) {
                options.onEmptyFree?.();
                return;
            }
            options.onGenerate(11, text);
        }
    });

    echoCountInput?.addEventListener('click', (event) => {
        // The count field sits next to the Echo switch; typing in it must not
        // toggle anything or close the panel.
        event.stopPropagation();
    });
    echoCountInput?.addEventListener('change', () => {
        const raw = echoCountInput.value.trim();
        const n = Math.trunc(Number(raw));
        const count = raw !== '' && Number.isFinite(n) && n >= 1 ? Math.min(n, 99) : 3;
        echoCountInput.value = String(count);
        options.onEchoCount?.(count);
        paint();
    });

    paint();

    return {
        element: root,
        refresh: paint,
        /** Show/hide the Cancel button while a run starts or ends. */
        setBusy: () => paint(),
    };
}
