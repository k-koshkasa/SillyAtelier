/**
 * Gates for the "every reply" Compose switches ("POV every reply" and
 * "Scenario every reply").
 *
 * When one is on, every finished assistant message gets one picture attached
 * to it — drawn from the player's eyes (POV mode) or from the chat's scenario
 * (Scenario mode). The two switches are exclusive: one reply gets one
 * automatic picture, never two. The decisions are isolated here — no DOM, no
 * SillyTavern globals — because they are the part with the failure modes:
 * firing twice for one message, firing for the user's own line, firing from
 * inside our own quiet prompt, or stomping on a tool-call request that is
 * already queued. test/auto.test.mjs covers those.
 */

/** Prompt mode number of the POV every-reply switch. */
export const AUTO_POV_MODE = 8;
/** Prompt mode number of the Scenario every-reply switch. */
export const AUTO_SCENARIO_MODE = 2;

/**
 * Identity of a rendered reply. Changes when the message changes (new text, new
 * swipe), which is what re-arms the auto render after a regenerate.
 * @param {number} index chat index
 * @param {{swipe_id?: number, mes?: string}|null|undefined} message
 * @returns {string}
 */
export function autoPovKey(index, message) {
    const swipe = Number(message?.swipe_id) || 0;
    const length = String(message?.mes ?? '').length;
    return `${index}|${swipe}|${length}`;
}

/**
 * Which "every reply" mode is active, or 0 when both switches are off.
 * POV and Scenario are exclusive: a stale store with both flags set resolves
 * to POV, so one reply still gets exactly one picture.
 * @param {{pov?: boolean, scenario?: boolean}} [flags]
 * @returns {number} prompt mode (8 or 2), 0 when off
 */
export function autoEveryReplyMode({ pov = false, scenario = false } = {}) {
    if (pov === true) {
        return AUTO_POV_MODE;
    }
    if (scenario === true) {
        return AUTO_SCENARIO_MODE;
    }
    return 0;
}

/**
 * The next values of the two exclusive "every reply" switches after clicking
 * one of them. Turning one on turns the other off; clicking the active one
 * turns both off.
 * @param {{pov_every_message?: boolean, scenario_every_message?: boolean}} [current]
 * @param {'pov'|'scenario'} kind which switch was clicked
 * @returns {{pov_every_message: boolean, scenario_every_message: boolean}}
 */
export function toggleEveryReply(current = {}, kind) {
    const key = kind === 'scenario' ? 'scenario_every_message' : 'pov_every_message';
    const on = current?.[key] !== true;
    return {
        pov_every_message: on && kind !== 'scenario',
        scenario_every_message: on && kind === 'scenario',
    };
}

/**
 * @param {object} state
 * @param {boolean} [state.enabled] extension enabled
 * @param {boolean} [state.everyMessage] one of the "every reply" switches is on
 * @param {boolean} [state.busy] an image pipeline is already running
 * @param {boolean} [state.generating] ST is still generating a reply
 * @param {boolean} [state.pendingTool] the model asked for its own picture
 * @param {number} [state.index] index of the message to illustrate
 * @param {{is_user?: boolean, is_system?: boolean, mes?: string, swipe_id?: number}|null} [state.message]
 * @param {string} [state.lastKey] key of the message already drawn
 * @returns {{fire: boolean, reason: string, key: string}}
 */
export function shouldAutoReply({
    enabled = false,
    everyMessage = false,
    busy = false,
    generating = false,
    pendingTool = false,
    index = -1,
    message = null,
    lastKey = '',
} = {}) {
    if (!enabled || everyMessage !== true) {
        return { fire: false, reason: 'off', key: '' };
    }
    if (!Number.isInteger(index) || index < 0 || !message) {
        return { fire: false, reason: 'no-message', key: '' };
    }
    // Our own quiet prompt ends with GENERATION_ENDED too; busy covers it.
    if (busy) {
        return { fire: false, reason: 'busy', key: '' };
    }
    if (generating) {
        return { fire: false, reason: 'generating', key: '' };
    }
    if (pendingTool) {
        return { fire: false, reason: 'pending-tool', key: '' };
    }
    if (message.is_user || message.is_system) {
        return { fire: false, reason: 'not-a-reply', key: '' };
    }
    if (!String(message.mes ?? '').trim()) {
        return { fire: false, reason: 'empty', key: '' };
    }
    const key = autoPovKey(index, message);
    if (key === lastKey) {
        return { fire: false, reason: 'duplicate', key };
    }
    return { fire: true, reason: 'ok', key };
}

/** Pre-Scenario name of the gate; kept for callers and tests that use it. */
export const shouldAutoPov = shouldAutoReply;
