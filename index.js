import {
    event_types,
    eventSource,
    generateQuietPrompt,
    getRequestHeaders,
    substituteParams,
    saveSettingsDebounced,
    systemUserName,
    appendMediaToMessage,
    isGenerating,
    chat_metadata,
    updateMessageBlock,
} from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import {
    clamp,
    saveBase64AsFile,
} from '../../../utils.js';
import { getMessageTimeStamp, humanizedDateTime } from '../../../RossAscends-mods.js';
import { MEDIA_DISPLAY, MEDIA_SOURCE, MEDIA_TYPE, SCROLL_BEHAVIOR } from '../../../constants.js';
import { ToolManager } from '../../../tool-calling.js';
import { Popup, callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../../../popup.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../../slash-commands/SlashCommandArgument.js';
import {
    applySamplingSettings,
    applySeedSetting,
    buildSamplingVocab,
    normalizeSampling,
    readWorkflowSampling,
    STEPS_LADDER,
} from './sampling.js';
import { buildIdentityDirective, applyIdentityTokens, prependMissingKeywords, subjectName } from './identity.js';
import { notify } from './notify.js';
import { createComfyProgress, comfyPromptBody } from './comfy-progress.js';
// Absorbed from SillyTavern-CharacterLoRA (retired): per-character + always-on
// LoRA machinery. Importing charlora.js also runs its side effects (UI blocks,
// bridge). applyLoraToWorkflow/workflowEntries/resolveEntryName feed the
// build-time injection in generateComfyImage; there is no global fetch hook.
import { applyLoraToWorkflow, workflowEntries, resolveEntryName, mountCharloraSettings } from './charlora.js';
import {
    addToLibrary,
    entryKey,
    libraryStackEntries,
    manualEntryFrom,
    poolItemToEntry,
    removeFromLibrary,
    rescanLibrary,
    updateEntry,
    validateLoraSelections,
} from './lora-library.js';
import { resolveKeywords } from './lora-keywords.js';
import {
    LORA_TOOL_NAME,
    buildCurationSystemPrompt,
    buildToolResultText,
    buildWhenDraftPrompt,
} from './lora-tools.js';
import { createLoraBoardWindow } from './lora-board-ui.js';
import { createAtelier } from './atelier.js';
import { createComposePanel } from './compose-ui.js';
import { settingsPanelHtml } from './settings-panel.js';
import { glyph } from './glyphs.js';
import { createVramHandoff } from './vram.js';
import { SETTINGS_TABS, defaultTab } from './settings-tabs.js';
import { HEALTH_DOWN, HEALTH_UP, createComfyHealth } from './health.js';
import { autoEveryReplyMode, shouldAutoReply, toggleEveryReply } from './auto.js';
import { makeWindowDraggable } from './window-drag.js';
import { echoSeeds, normalizeEchoCount, prepare, composePrompt } from './graph.js';
import {
    MAX_REFS,
    REF_DIR,
    chatKey,
    findKindConflicts,
    readBoard,
    referenceDirectives,
    refClauses,
    refFileName,
    resolveTags,
    selectionGates,
    addConcept,
    findSame,
    matchConcepts,
    pinnedConcepts,
    isUserImagesPath,
    probeComfyForRefs,
    removeConcept,
    setDetail,
    setFrozen,
    setPinned,
    sharedRefName,
    uploadReference,
    writeBoard,
} from './refs.js';
import { createBoardWindow } from './board-ui.js';
import { createGlobalBoardWindow } from './global-board.js';
import { createDebugWindow } from './debug-ui.js';
import { mapPool } from './pool.js';
import { beginRun, endRun, record as recordCall } from './debug-log.js';
import { stripTextToolCalls } from './tool-text.js';
import {
    EMPTY_SETTINGS,
    IMAGE_DIR,
    SETTINGS_KEY,
    freshSettings,
    migrateLegacySettings,
    optionalNumber,
    optionalText,
    requireConfig,
    toolRegistrationWanted,
} from './config.js';
import {
    MODE_BRIEFS,
    ORIENTATION_RULE,
    modeDisplay,
    buildBakeQuietPrompt,
    buildBakeRequest,
    buildLocalBakePrompt,
    buildImageRequest,
    buildLorasRule,
    buildQuietPrompt,
    buildRefsRule,
    messageText,
    normalizeBakePrompt,
    parseLorasSegment,
    parseRefsSegment,
    parseSegmentReply,
    pickOrientation,
    promptBudget,
} from './prompt.js';
import { sendOpenAIRequest, oai_settings } from '../../../openai.js';

export { MODULE_NAME };

const MODULE_NAME = SETTINGS_KEY;
const INSTRUCTION_URL = new URL('./sillyatelier.txt', import.meta.url);
// Pre-release preset filename; only read when the shipped file is absent.
const LEGACY_INSTRUCTION_URL = new URL('./krea2.txt', import.meta.url);

// ============================ PLANNED PROMPT LAYOUT ============================
// MODE_BRIEFS, the sheet builders and buildImageRequest live in prompt.js
// (DOM-free, unit-tested there). This file supplies the raw sources.

// No run configuration ships with this extension: endpoint, workflow, model,
// text encoder, resolution, steps and sampler all start empty. The panel asks
// for them; `requireConfig()` refuses to generate until they are chosen.
// See config.js for the list and for what is deliberately *not* a default.
const DEFAULT_SETTINGS = EMPTY_SETTINGS;

function settings() {
    // One-time migration from the pre-release settings key (krea2_gen).
    migrateLegacySettings(extension_settings);
    if (!extension_settings[MODULE_NAME] || typeof extension_settings[MODULE_NAME] !== 'object') {
        extension_settings[MODULE_NAME] = freshSettings();
    }
    const store = extension_settings[MODULE_NAME];
    // One-time migration: legacy fixed width/height -> orientation-neutral
    // short/long sides (min/max keeps the exact same picture shape).
    if (!('short_side' in store) && ('width' in store || 'height' in store)) {
        const w = Number(store.width) || 1024;
        const h = Number(store.height) || 1024;
        store.short_side = Math.min(w, h);
        store.long_side = Math.max(w, h);
    }
    for (const [key, value] of Object.entries(freshSettings())) {
        if (!(key in store)) {
            store[key] = value;
        }
    }
    return store;
}

/**
 * Live chat as the history source.
 *
 * The event's `chat` array is what the prompt manager finally assembled: it is
 * trimmed to the token budget, its system/narrator messages have been merged
 * away, and other extensions rewrite message bodies in it. The conversation
 * itself is the ground truth for an image prompt, so the request is built from
 * getContext().chat instead — full history, narrator lines intact, and no
 * chance of picking up this extension's own quiet prompt.
 *
 * @returns {Array<{role: string, content: string, name?: string}>} oldest -> newest
 */
function liveHistory() {
    try {
        const context = getContext();
        const chat = Array.isArray(context?.chat) ? context.chat : [];
        const out = [];
        for (const entry of chat) {
            if (!entry || entry.is_system) {
                continue;
            }
            const swipe = Array.isArray(entry.swipe_info) ? entry.swipe_info.at(-1) : null;
            const mes = String(entry.mes ?? swipe?.mes ?? '').trim();
            if (!mes) {
                continue;
            }
            // Narrator/system-role turns stay visible to the writer model: in a
            // story-style chat they are often the only scene description there is.
            const role = entry.is_user ? 'user' : entry.extra?.type === 'narrator' ? 'system' : 'assistant';
            out.push({ role, content: mes, name: String(entry.name || '').trim() });
        }
        return out;
    } catch {
        return [];
    }
}

/**
 * The event array is only used when the live chat is empty (no chat loaded).
 * @param {any[]} chat
 */
function eventHistory(chat) {
    return chat
        .filter(message => message && (message.role === 'user' || message.role === 'assistant'))
        .filter(message => messageText(message).trim())
        .map(message => ({
            role: message.role,
            content: message.content,
            name: String(message.name || '').trim(),
        }));
}

/** Persona currently selected for the chat (the personaDescription ST would send). */
function currentPersona() {
    try {
        const context = getContext();
        const power = context?.powerUserSettings ?? {};
        const avatar = context?.characters?.[Number(context?.characterId)]?.avatar;
        const perCharacter = avatar ? power.persona_descriptions?.[avatar]?.description : '';
        return {
            name: String(context?.name1 || power.default_persona || '').trim(),
            description: String(perCharacter || power.persona_description || '').trim(),
        };
    } catch {
        return { name: '', description: '' };
    }
}

/** Scenario of the current chat: chat-level override, else the character card. */
function currentScenario(character) {
    try {
        const context = getContext();
        return String(context?.chatMetadata?.scenario || character?.scenario || character?.data?.scenario || '').trim();
    } catch {
        return '';
    }
}

// ============================ INSTRUCTION LOAD ============================

let shippedInstruction = '';

async function fetchShippedInstruction() {
    const read = async (url) => {
        const response = await fetch(url, { cache: 'no-cache' });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        return await response.text();
    };
    try {
        return await read(INSTRUCTION_URL);
    } catch (error) {
        // Alias for installs that still carry the pre-release preset file.
        try {
            const legacy = await read(LEGACY_INSTRUCTION_URL);
            if (legacy) {
                return legacy;
            }
        } catch {
            // fall through to the error below
        }
        console.error('[SillyAtelier] could not load sillyatelier.txt', error);
        return '';
    }
}

function effectiveInstruction() {
    const state = settings();
    const custom = String(state.instruction || '').trim();
    return state.use_custom && custom ? state.instruction : shippedInstruction;
}

// ============================ LLM PROMPT GENERATION ============================

// Scoped request rebuild: active only while THIS extension waits on its own
// quiet-prompt call, so no marker matching against the assembled chat is needed.
let rebuildSpec = null;
// Dedicated reference-description request: replaces the whole chat array with
// [bake system instruction, user subject brief], so no history or scene preset
// leaks into a baked reference's prompt.
let bakeRebuildSpec = null;

function onChatPromptReady(eventData) {
    const chat = eventData?.chat;
    if (!Array.isArray(chat)) {
        return;
    }

    if (bakeRebuildSpec) {
        const rewritten = buildBakeRequest(bakeRebuildSpec);
        chat.splice(0, chat.length, ...rewritten);
        recordCall(currentRunId, 'llm', `reference writer request (${rewritten.length} messages)`, rewritten);
        console.log(`[SillyAtelier] reference request rebuilt: ${bakeRebuildSpec.kind} "${bakeRebuildSpec.label}"`);
        return;
    }

    if (!rebuildSpec) {
        return;
    }

    // History comes from the live chat, not from the assembled request: the
    // request is budget-trimmed and has already lost its narrator/system turns,
    // which is how "only the last message" happened. The event array is the
    // fallback for the no-chat-loaded case.
    const live = liveHistory();
    const history = live.length ? live : eventHistory(chat);
    const character = imageCharacter();
    const state = settings();

    const rewritten = buildImageRequest({
        instruction: rebuildSpec.instruction,
        brief: rebuildSpec.brief,
        mode: rebuildSpec.mode,
        history,
        contextCount: state.context_count,
        budget: promptBudget({
            maxContext: oai_settings?.openai_max_context,
            maxTokens: oai_settings?.openai_max_tokens,
        }),
        extraSystem: rebuildSpec.extraSystem ?? [],
        sources: {
            character: state.include_character === false ? null : character,
            persona: currentPersona(),
            scenario: currentScenario(character),
        },
    });
    // openai.js passes this same array onward, so the rebuild has to be in place.
    chat.splice(0, chat.length, ...rewritten);
    recordCall(currentRunId, 'llm', `writer request (${rewritten.length} messages)`, rewritten);

    console.log(
        `[SillyAtelier] request rebuilt: ${rewritten.length} messages from ${history.length} chat messages ` +
        `(${modeDisplay(rebuildSpec.mode)}, sillyatelier.txt preset, first=[${rewritten[0]?.role}] last=[${rewritten[rewritten.length - 1]?.role}])`,
    );
}

eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, onChatPromptReady);

// ---- per-request "no thinking" (enable_thinking: false) -------------------
// The ST backend rebuilds the upstream request from a whitelisted set of body
// keys, so an extra top-level key would be dropped on the floor: the switch
// rides along inside custom_include_body, which the backend merges into the
// body (src/endpoints/backends/chat-completions.js, mergeObjectWithYaml).
// Basalt reads the top-level enable_thinking natively; llama.cpp-family
// servers pass it to the chat template; anything else ignores it.
// Active only while THIS extension waits on its own rounds (writer quiet
// prompt + curation round), scoped exactly like rebuildSpec above.
let noThinkActive = false;

// Single-flight: only one SillyAtelier prompt round (writer, bake description,
// LoRA WHEN draft) may be waiting on a quiet prompt at a time. The rebuild
// specs above are consumed by whichever quiet prompt fires next, so a second
// concurrent round would receive the first round's rewritten chat.
let promptRoundActive = false;

/** @returns {() => void} release function */
function beginPromptRound() {
    if (promptRoundActive) {
        throw new BusyError('Another SillyAtelier prompt round is already running.');
    }
    promptRoundActive = true;
    let released = false;
    return () => {
        if (!released) {
            released = true;
            promptRoundActive = false;
        }
    };
}

/** @param {any} eventData */
function onChatSettingsReadyNoThink(eventData) {
    if (!noThinkActive || !eventData || typeof eventData !== 'object') {
        return;
    }
    const body = String(eventData.custom_include_body ?? '');
    // Idempotent: a user include_body that already sets the key wins.
    if (/^\s*enable_thinking\s*:/m.test(body)) {
        return;
    }
    eventData.custom_include_body = body.trim()
        ? `${body.replace(/\s+$/, '')}\nenable_thinking: false\n`
        : 'enable_thinking: false\n';
}

eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, onChatSettingsReadyNoThink);

/** Character the picture is of: the selected one, or the last speaker in a group. */
function imageCharacter() {
    try {
        const context = getContext();
        if (context?.groupId) {
            const chat = Array.isArray(context.chat) ? context.chat : [];
            for (let i = chat.length - 1; i >= 0; i -= 1) {
                const message = chat[i];
                if (!message || message.is_user || message.is_system) {
                    continue;
                }
                const member = (context.characters || []).find(c => c?.name === message.name);
                if (member) {
                    return member;
                }
            }
            return null;
        }
        const id = Number(context?.characterId);
        if (!Number.isFinite(id) || id < 0) {
            return null;
        }
        return context.characters?.[id] ?? null;
    } catch (error) {
        console.error('[SillyAtelier] could not resolve the character', error);
        return null;
    }
}

/**
 * The name the prompt actually uses for the subject: this character's LoRA
 * identity token if the CharacterLoRA bridge encodes one, else the display
 * name. Reference directives name the subject with this — they used to receive
 * the character object itself and printed "[object Object]" into every clause.
 *
 * @param {any} character result of imageCharacter()
 * @returns {Promise<string>}
 */
async function subjectNameFor(character) {
    if (!character) {
        return '';
    }
    try {
        const bridge = /** @type {any} */ (globalThis).characterLora;
        const tokens = bridge?.personaTokens ? await bridge.personaTokens([character]) : [];
        return subjectName(character, tokens);
    } catch (error) {
        console.warn('[SillyAtelier] subject token lookup failed', error);
        return String(character.name ?? '');
    }
}

/**
 * Persona-lock tokens from the CharacterLoRA bridge: keywords of LoRAs that
 * encode a character's identity. The prompt-writing model is told to name the
 * subject by the token instead of the display name ("ohxw_jane is sitting on
 * the porch"). Group scene modes collect tokens for every group member so a
 * multi-character picture names each one by its own token; Character and
 * Face close-up modes get the
 * hard rule for the primary character. Returns [] when the bridge is absent.
 */
async function personaTokens(primary, modeKey) {
    const bridge = globalThis.characterLora;
    if (!bridge?.personaTokens) {
        return [];
    }
    try {
        const context = getContext();
        const chars = [];
        if (context?.groupId && modeKey !== 0 && modeKey !== 5) {
            for (const name of context.members || []) {
                const member = (context.characters || []).find(c => c?.name === name);
                if (member) {
                    chars.push(member);
                }
            }
        }
        if (primary) {
            chars.unshift(primary);
        }
        return await bridge.personaTokens(chars);
    } catch (error) {
        console.warn('[SillyAtelier] persona token lookup failed', error);
        return [];
    }
}

/**
 * Asks the chat-connected LLM for an image prompt.
 * @param {number} modeKey generation mode key
 * @param {string} trigger free-form trigger text
 * @returns {Promise<{prompt: string, tags: Array<{kind: string, label: string}>, loraSelections: Array<{entry: Record<string, any>, effect: number|undefined}>}>}
 *   the ComfyUI-bound prompt, any reference tags the writer named, and the
 *   validated LoRA selections (curation round first, writer segment second)
 */
async function generateImagePrompt(modeKey, trigger) {
    const state = settings();
    const instruction = effectiveInstruction();
    if (!instruction.trim()) {
        throw new Error('The system preset (sillyatelier.txt) is empty.');
    }

    modeKey = Number(modeKey);
    if (Number.isNaN(modeKey)) {
        modeKey = 4;
    }
    const briefTemplate = MODE_BRIEFS[modeKey] ?? MODE_BRIEFS[4];
    const briefBase = modeKey === 11
        ? String(trigger || '').trim()
        : substituteParams(String(briefTemplate)).trim();
    // Persona-locked character LoRAs. The writer is only *told* about the tokens
    // when the panel asks for it; by default the same job is done after the fact
    // by applyIdentityTokens() below, which the model cannot ignore.
    const tokens = await personaTokens(imageCharacter(), modeKey);
    const identity = state.identity_llm
        ? buildIdentityDirective(tokens, modeKey === 0 || modeKey === 5)
        : '';
    // Reference library: the writer sees exactly what this chat already has —
    // labels, aliases, detail, what is forced, what is frozen — as its own
    // system block, before the situation, together with the hard rules for
    // choosing (one location, at most N). It is also told how to tag something
    // that does not exist.
    const board = readBoard(chat_metadata);
    const refsRule = state.refs_enabled || board.pinned.length
        ? buildRefsRule(board.concepts, { pinned: board.pinned, frozen: board.frozen, limit: MAX_REFS })
        : '';
    // LoRA library: the writer ALWAYS sees the Tier-1 census (one line per
    // enabled, user-described entry: exact name + the user's own "when" rule,
    // [tunable min–max] markers where an effect rating is allowed) and may
    // answer with an optional LoRAs segment. The optional tool-enabled
    // curation round runs before the writer; its picks are merged ahead of
    // the writer's. An empty library means no block and no segment at all.
    const loraLibrary = readLoraLibrary();
    const loraVisible = loraLibrary.filter((entry) => entry?.enabled !== false && String(entry?.when || '').trim());
    const lorasRule = loraVisible.length ? buildLorasRule(loraVisible) : '';
    const brief = [briefBase, identity, ORIENTATION_RULE].filter(Boolean).join('\n');
    const quietPrompt = buildQuietPrompt(instruction, brief);

    // Curation round (opt-in, degrades silently): a separate 'normal' request
    // on the same backend, because ST's tool pipeline skips the 'quiet' type
    // the writer runs as. Any failure leaves the writer-only path untouched.
    // noThinkActive scopes enable_thinking:false to this extension's own
    // rounds (see onChatSettingsReadyNoThink); both writing rounds get it.
    const noThink = state.no_think_rounds === true;
    /** @type {Array<{entry: Record<string, any>, effect: number|undefined}>} */
    let curationSelections = [];
    if (state.lora_curation) {
        // Every skip leaves a trace: "the prepass never ran" must be
        // distinguishable from "it ran and picked nothing" in the debug panel.
        if (!loraVisible.length) {
            recordCall(currentRunId, 'llm', 'curation round skipped',
                'no enabled library entry has a WHEN line — the census this round reads would be empty');
        } else if (isGenerating()) {
            // Never flip oai_settings.stream while a user reply is in flight.
            recordCall(currentRunId, 'llm', 'curation round skipped',
                'a chat reply is generating — the stream flag is left alone');
        } else if (!ToolManager.isToolCallingSupported()) {
            recordCall(currentRunId, 'llm', 'curation round skipped',
                'ST reports tool calling unsupported for the current API settings (function calling / source / prompt post-processing)');
        } else {
            noThinkActive = noThink;
            try {
                curationSelections = await runLoraCurationRound(sceneContextText());
            } catch (error) {
                console.warn('[SillyAtelier] LoRA curation round failed; writer-only selection continues.', error);
                recordCall(currentRunId, 'llm', 'curation round failed',
                    error instanceof Error ? error.message : String(error));
            } finally {
                noThinkActive = false;
            }
        }
    }

    let raw;
    // Single-flight: the rebuild spec is consumed by whichever quiet prompt
    // fires next, so only one SillyAtelier prompt round may be in flight.
    const endPromptRound = beginPromptRound();
    try {
        rebuildSpec = { instruction, brief, mode: modeKey, extraSystem: [refsRule, lorasRule].filter(Boolean) };
        toastr.info('Generating the image prompt…', 'SillyAtelier');
        if (noThink) {
            recordCall(currentRunId, 'llm', 'no-thinking writing rounds',
                'enable_thinking: false appended to custom_include_body for the writer (and curation) requests');
        }
        noThinkActive = noThink;
        throwIfCancelled();
        raw = await generateQuietPrompt({ quietPrompt });
        throwIfCancelled();
    } finally {
        noThinkActive = false;
        rebuildSpec = null;
        endPromptRound();
    }

    recordCall(currentRunId, 'llm', 'writer reply (raw)', raw);
    const { tags, rest } = parseRefsSegment(raw);
    const { picks: loraPicks, rest: restAfterLoras } = parseLorasSegment(rest);
    let prompt = parseSegmentReply(restAfterLoras);
    // ST can hand back garbage on chat-completion failure (e.g. literal "undefined"/"null");
    // never send that to ComfyUI.
    const normalized = String(prompt || '').trim();
    if (normalized.toLowerCase() === 'undefined' || normalized.toLowerCase() === 'null') {
        prompt = '';
    }
    console.log('[SillyAtelier] LLM image prompt:', prompt);

    if (state.edit_prompt) {
        const edited = await Popup.show.input('Review and edit the image prompt:', '', prompt);
        if (typeof edited !== 'string') {
            throw new CancelledError('Cancelled by user.');
        }
        prompt = String(edited).trim();
    }

    if (!prompt) {
        throw new Error('Prompt generation produced no text.');
    }
    // Normalize: the prompt always starts with the orientation word; the
    // orientation picker reads it back off the front when packing the request.
    const orient = pickOrientation(prompt);
    prompt = `${orient.orientation}, ${orient.rest}`;
    // Deterministic identity pass: every mention of the character's display name
    // (full name or any single word of it, any case) becomes the LoRA token. This
    // is what makes the token non-optional — the model can be confused, the
    // rewrite cannot. Idempotent, so running it twice changes nothing.
    const identityPass = applyIdentityTokens(prompt, tokens);
    if (identityPass.replaced) {
        console.log(`[SillyAtelier] identity tokens rewritten: ${identityPass.terms.join(', ')}`);
    }
    // Validate the writer's segment against the library: unknown/disabled/
    // path-less names drop with a warning; effects clamp to 1-10 and only
    // tunable entries keep one. Curation picks come first; the writer may add
    // (dedup by entry id), never override.
    const { selections: writerSelections, warnings: loraWarnings } = validateLoraSelections(loraPicks, loraLibrary);
    for (const warning of loraWarnings) {
        console.warn(`[SillyAtelier] LoRA segment: ${warning}`);
    }
    const curatedIds = new Set(curationSelections.map((/** @type {any} */ sel) => sel.entry?.id));
    const loraSelections = [
        ...curationSelections,
        ...writerSelections.filter((/** @type {any} */ sel) => !curatedIds.has(sel.entry?.id)),
    ];
    if (loraSelections.length || loraWarnings.length) {
        recordCall(currentRunId, 'llm', 'lora selections', {
            curation: curationSelections.map((sel) => sel.entry?.name),
            writer: writerSelections.map((sel) => ({ name: sel.entry?.name, effect: sel.effect })),
            warnings: loraWarnings,
        });
    }
    // An empty identity record says WHY: either the character has no LoRA
    // entries at all, or entries carry a trigger keyword whose Identity
    // (persona lock) flag was never set — the flag is what turns an entry
    // into an identity token (bridge.personaTokens requires both).
    /** @type {any} */
    let identityInfo;
    if (tokens.length) {
        identityInfo = {
            mode: state.identity_llm ? 'directive+rewrite' : 'rewrite',
            replaced: identityPass.replaced,
            terms: identityPass.terms,
        };
    } else {
        identityInfo = { tokens: 0, why: 'no character LoRA entries on this character' };
        try {
            const bridge = /** @type {any} */ (globalThis).characterLora;
            const cardEntries = (await bridge?.entries?.(imageCharacter())) || [];
            const unflagged = cardEntries.filter(
                (/** @type {any} */ entry) => String(entry?.keyword || '').trim() && !entry?.persona_lock,
            );
            if (unflagged.length) {
                identityInfo = {
                    tokens: 0,
                    why: `${unflagged.length} entr${unflagged.length === 1 ? 'y' : 'ies'} on this character carry a trigger keyword but no Identity (persona lock) flag — tick Identity on the LoRA card, or re-add it from the library (Identity-tagged entries arrive pre-flagged)`,
                };
            }
        } catch {
            // diagnostic only — never block the generation over it
        }
    }
    recordCall(currentRunId, 'llm', 'scene prompt + tags', {
        prompt: identityPass.prompt,
        tags,
        identity: identityInfo,
    });
    return { prompt: identityPass.prompt, tags, loraSelections };
}

// ============================ COMFYUI REQUEST PACKING ============================
// Same contract as the stock stable-diffusion extension: fetch the workflow file
// saved in ST, swap placeholder string values, hand the graph to ST's ComfyUI
// proxy which posts /prompt and polls /history.

function escapeAttr(value) {
    return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

async function listComfyWorkflows() {
    try {
        const response = await fetch('/api/sd/comfy/workflows', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
        });
        if (!response.ok) {
            return [];
        }
        const data = await response.json();
        return Array.isArray(data) ? data.filter((x) => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

async function listComfyModels(url) {
    try {
        const response = await fetch('/api/sd/comfy/models', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ url }),
        });
        if (!response.ok) {
            return [];
        }
        const data = await response.json();
        return Array.isArray(data) ? data : [];
    } catch {
        return [];
    }
}

/**
 * @param {string} url ComfyUI base URL
 * @returns {Promise<string[]>} every clip_name CLIPLoader offers
 */
async function listComfyTextEncoders(url) {
    try {
        const base = String(url || '').replace(/\/+$/, '');
        if (!base) {
            return [];
        }
        const response = await comfyPeerFetch(`${base}/object_info/CLIPLoader`, { timeoutMs: 15000 });
        if (!response.ok) {
            return [];
        }
        const data = await response.json();
        const list = data?.CLIPLoader?.input?.required?.clip_name?.[0];
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

async function fetchWorkflow(fileName) {
    const response = await fetch('/api/sd/comfy/workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ file_name: fileName }),
    });
    if (!response.ok) {
        const text = await response.text();
        throw new Error(`Could not load workflow "${fileName}".\n\n${text}`);
    }
    return await response.json();
}

/**
 * Base64 for a Blob without FileReader (the image may be a same-origin fetch).
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

/**
 * Concepts this prompt names, pulled from the chat's reference board and pushed
 * into ComfyUI's input folder. This is the fallback path (no resolved refs were
 * handed in): it cannot ask the player anything, so it applies the one-location
 * rule deterministically — first match wins — and records the drop.
 * A concept without `detail_px` is skipped loudly instead of being given a
 * default; a missing file is an error, not a silently text-only image.
 * @param {string} prompt
 * @param {string} comfyUrl
 * @returns {Promise<Array<{concept: any, name: string}>>}
 */
async function collectReferences(prompt, comfyUrl) {
    const board = readBoard(chat_metadata);
    if (!board.concepts.length) {
        return [];
    }
    // Whole-word match, same rule as the main selection path (frozen skipped).
    const picked = matchConcepts(board, String(prompt || ''), MAX_REFS);
    /** @type {Array<any>} */
    const kept = [];
    for (const concept of picked) {
        if (kept.some((other) => other.kind === 'location' && concept.kind === 'location')) {
            recordCall(currentRunId, 'refs', `handler fallback: dropped "${concept.label}"`, {
                why: 'only one location per picture (fallback path keeps the first)',
            });
            continue;
        }
        kept.push(concept);
    }
    /** @type {Array<{concept: any, name: string}>} */
    const out = [];
    for (const concept of kept) {
        if (!concept.detail_px) {
            console.warn(`[SillyAtelier] concept "${concept.label}" has no detail_px; skipped`);
            continue;
        }
        try {
            out.push({ concept, name: await uploadConcept(concept, comfyUrl) });
        } catch (conceptError) {
            const why = String(conceptError?.message ?? conceptError);
            console.warn(`[SillyAtelier] concept "${concept.label}" skipped: ${why}`);
            recordCall(currentRunId, 'refs', `concept "${concept.label}" skipped`, { why });
        }
    }
    return out;
}

/**
 * Push one concept's file into ComfyUI and return the LoadImage name.
 * @param {any} concept
 * @param {string} comfyUrl
 * @returns {Promise<string>}
 */
async function uploadConcept(concept, comfyUrl) {
    // JS-URL-002 guard: concept.image is only ever fetched same-origin. An
    // external http(s)/data URL (hand-edited or imported chat_metadata) would
    // leak the browser's IP to that host and stream its body into the upload.
    if (!isUserImagesPath(concept.image)) {
        throw new Error(`reference "${concept.label}" points outside user/images (${String(concept.image || '(none)').slice(0, 120)}) - move the file into user/images/${REF_DIR} or re-bake it.`);
    }
    // The upload is a browser→ComfyUI call: if that hop is blocked (CORS off, a
    // different host, an https page fetching http ComfyUI, a phone where
    // 127.0.0.1 is the phone) or no reference-encoder node is installed, say so here
    // instead of failing later with a bare "Failed to fetch".
    try {
        const refsNode = String(settings().refs_node || '').trim();
        await probeComfyForRefs(comfyUrl, { fetchImpl: comfyPeerFetch, classes: refsNode ? [refsNode] : undefined });
        const response = await fetch(concept.image);
        if (!response.ok) {
            throw new Error(`reference "${concept.label}" is missing on disk (${concept.image})`);
        }
        const blob = await response.blob();
        const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        return await uploadReference({
            comfyUrl,
            fileBase64: await blobToBase64(blob),
            fileName: refFileName(chatKey(getContext()?.chatId), concept.kind, concept.label, ext),
            mime: blob.type || 'image/png',
        });
    }
    catch (hopError) {
        // The hop does not have to succeed for the reference to be wired: bakes
        // write into user/images/SillyAtelier-refs, which is also ComfyUI's
        // input/SillyAtelier-refs through the junction, so the graph can load the file
        // with no upload at all. Wire that shared name instead — the hop error
        // only stands when the reference file itself is gone or lives outside
        // user/images, where nothing is shared.
        const shared = sharedRefName(concept.image);
        if (!shared) {
            throw hopError;
        }
        const check = await fetch(concept.image); // same origin as the page: exists iff ok
        if (!check.ok) {
            throw hopError;
        }
        const hopMessage = String((/** @type {any} */ (hopError))?.message ?? hopError);
        console.warn(`[SillyAtelier] browser→ComfyUI hop unavailable (${hopMessage}); wiring "${concept.label}" from the shared ${REF_DIR} folder instead`);
        recordCall(currentRunId, 'refs', `reference "${concept.label}" via shared folder (hop failed)`, {
            load_image_name: shared,
            hop_error: hopMessage,
        });
        return shared;
    }
}

/**
 * Ask the player which of several references of one exclusive kind (location)
 * wins. A picture happens in one place; wiring both does not add detail, it
 * averages two rooms into a collage. Cancelling keeps the first usable candidate
 * (the one that was pinned/tagged first, and that can actually be wired) so a
 * generation never stalls on the dialog.
 * @param {{kind: string, items: Array<{concept: any, reason: string, pinned: boolean}>}} conflict
 * @returns {Promise<{id: string, byPlayer: boolean}>} the winning concept id and who
 *   decided: the player, or the default (first usable candidate) when the dialog
 *   was cancelled or failed
 */
async function chooseConflictReference(conflict) {
    // Offer the usable candidates first: a concept without detail_px cannot be
    // wired at all, so it should never be the default pick.
    const items = [...conflict.items].sort((a, b) => {
        const aUsable = Number(a.concept.detail_px) > 0 ? 0 : 1;
        const bUsable = Number(b.concept.detail_px) > 0 ? 0 : 1;
        return aUsable - bUsable;
    });
    const rows = items.map((item, index) => `
        <label style="display:flex;align-items:center;gap:6px;margin:4px 0;">
            <input type="radio" name="krea2_pick_ref" value="${escapeAttr(item.concept.id)}" ${index === 0 ? 'checked' : ''}/>
            <span><b>${escapeAttr(item.concept.label)}</b>
            <small>· ${escapeAttr(item.reason)}${item.pinned ? ' · forced' : ''}${item.concept.detail_px ? '' : ' · no detail, will be skipped'}</small></span>
        </label>`).join('');
    const html = `<h3>Two ${escapeAttr(conflict.kind)} references for one picture</h3>
        <p>Only one ${escapeAttr(conflict.kind)} can be attached — the scene happens in one place. Pick the one this picture uses:</p>
        ${rows}`;
    let picked = items[0].concept.id;
    try {
        const result = await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', {
            okButton: 'Use this one',
            cancelButton: 'Keep the first',
            allowEscapeClose: true,
            onOpen: (popup) => {
                popup.dlg?.querySelectorAll('input[name="krea2_pick_ref"]').forEach((radio) => {
                    radio.addEventListener('change', () => {
                        const el = /** @type {HTMLInputElement} */ (radio);
                        if (el.checked) {
                            picked = el.value;
                        }
                    });
                });
            },
            onClosing: (popup) => {
                const checked = /** @type {HTMLInputElement|null} */ (
                    popup.dlg?.querySelector('input[name="krea2_pick_ref"]:checked')
                );
                if (checked?.value) {
                    picked = checked.value;
                }
                return true;
            },
        });
        if (result === POPUP_RESULT.CANCELLED) {
            return { id: items[0].concept.id, byPlayer: false };
        }
        return { id: picked, byPlayer: true };
    } catch (error) {
        console.warn('[SillyAtelier] reference conflict popup failed; keeping the first', error);
        return { id: items[0].concept.id, byPlayer: false };
    }
}

/**
 * Resolve the writer's tags against this chat's board, bake what is missing,
 * and upload everything. Tags in, LoadImage names out — in tag order, so the
 * clause numbering in the prompt still matches the wiring.
 *
 * Selection order: forced pins -> writer tags -> bake missing tags -> whole-word
 * match against the turn. Frozen concepts are skipped at every step, and a
 * second reference of an exclusive kind (location) is resolved by asking the
 * player rather than by wiring both.
 * @param {Array<{kind: string, label: string}>} tags
 * @param {string} scenePrompt
 * @param {any} state
 * @param {string} [contextText]
 * @param {{llm?: string, filename?: string, saved?: boolean}|null} [prepared]
 *   the slot saved before the image prompt, so a bake does not save the writer
 *   prompt's KV over it
 * @returns {Promise<Array<{concept: any, name: string, pinned: boolean}>>}
 */
async function prepareReferences(tags, scenePrompt, state, contextText = '', prepared = undefined) {
    const board = readBoard(chat_metadata);
    const forced = pinnedConcepts(board);
    if (!state.refs_enabled && !forced.length) {
        return [];
    }
    const frozen = new Set(board.frozen || []);
    /** @type {Array<{concept: any, pinned: boolean, reason: string}>} */
    const chosen = [];
    /** @type {Array<{label: string, kind: string, why: string}>} */
    const rejected = [];
    /** @param {any} concept @param {string} reason @param {boolean} [isPinned] */
    const add = (concept, reason, isPinned = false) => {
        if (!concept) {
            return;
        }
        if (frozen.has(concept.id) && !isPinned) {
            rejected.push({ label: concept.label, kind: concept.kind, why: 'frozen — never picked' });
            return;
        }
        if (chosen.length >= MAX_REFS) {
            rejected.push({ label: concept.label, kind: concept.kind, why: `over the ${MAX_REFS}-reference limit` });
            return;
        }
        if (chosen.some((item) => item.concept.id === concept.id)) {
            return;
        }
        chosen.push({ concept, pinned: isPinned, reason });
    };

    // Forced concepts lead: the user asked for them by hand, so they get the
    // first Picture numbers and survive a prompt that names nothing.
    for (const concept of forced) {
        add(concept, 'pinned', true);
    }

    if (tags && tags.length) {
        const { refs, missing, blocked } = resolveTags(board, tags);
        for (const concept of refs.slice(0, MAX_REFS)) {
            add(concept, 'tag');
        }
        for (const block of blocked) {
            // A frozen concept is not baked: re-drawing it would put a concept
            // the player switched off straight back into the picture.
            rejected.push({ label: block.label, kind: block.kind, why: 'frozen — tag ignored' });
        }
        for (const miss of missing.slice(0, 2)) {
            if (chosen.length >= MAX_REFS) {
                break;
            }
            const baked = await bakeConcept(miss.kind, miss.label, '', state, prepared);
            if (baked) {
                add(baked, 'bake');
            }
        }
    }

    // Deterministic pass over what the turn actually says. The writer omits
    // things, and a prop the user just picked up ("she raises the Ankh") has to
    // be wired even when the prose never names it.
    const haystack = `${contextText}\n${scenePrompt}`.trim();
    for (const concept of matchConcepts(board, haystack, MAX_REFS + 4)) {
        add(concept, 'context');
    }

    // One place per picture. Ask instead of guessing, then drop the losers before
    // anything is uploaded, so the clause numbering is computed from the final list.
    const conflicts = findKindConflicts(chosen);
    for (const conflict of conflicts) {
        const { id: keepId, byPlayer } = await chooseConflictReference(conflict);
        for (const item of conflict.items) {
            if (item.concept.id === keepId) {
                continue;
            }
            const at = chosen.indexOf(item);
            if (at !== -1) {
                chosen.splice(at, 1);
            }
            rejected.push({
                label: item.concept.label,
                kind: item.concept.kind,
                why: byPlayer
                    ? `dropped: only one ${conflict.kind} per picture (player picked "${conflict.items.find((i) => i.concept.id === keepId)?.concept.label}")`
                    : `dropped: only one ${conflict.kind} per picture (kept the first by default)`,
            });
        }
        recordCall(currentRunId, 'refs', `conflict: kept "${chosen.find((c) => c.concept.id === keepId)?.concept.label}"`, {
            kind: conflict.kind,
            candidates: conflict.items.map((item) => ({ label: item.concept.label, reason: item.reason })),
            picked: keepId,
            by: byPlayer ? 'player' : 'default (cancelled)',
        });
    }

    recordCall(currentRunId, 'refs', `selection: ${chosen.length} of ${board.concepts.length}`, {
        refsEnabled: state.refs_enabled,
        tags: tags || [],
        searched: haystack.slice(0, 700),
        chosen: chosen.map((item) => ({
            label: item.concept.label, kind: item.concept.kind, reason: item.reason, pinned: item.pinned,
        })),
        notChosen: [
            ...rejected,
            ...board.concepts
                .filter((/** @type {any} */ c) => !chosen.some((item) => item.concept.id === c.id))
                .filter((/** @type {any} */ c) => !rejected.some((r) => r.label === c.label && r.kind === c.kind))
                .map((/** @type {any} */ c) => ({
                    label: c.label,
                    kind: c.kind,
                    why: c.detail_px ? 'label not in the turn or the prompt' : 'no detail_px',
                })),
        ],
    });

    /** @type {Array<{concept: any, name: string, pinned: boolean}>} */
    const out = [];
    for (const item of chosen) {
        if (!item.concept.detail_px) {
            console.warn(`[SillyAtelier] concept "${item.concept.label}" has no detail_px; skipped`);
            continue;
        }
        try {
            out.push({
                concept: item.concept,
                name: await uploadConcept(item.concept, state.url),
                pinned: item.pinned,
            });
        } catch (conceptError) {
            const why = String(conceptError?.message ?? conceptError);
            console.warn(`[SillyAtelier] concept "${item.concept.label}" skipped: ${why}`);
            recordCall(currentRunId, 'refs', `concept "${item.concept.label}" skipped`, { why });
        }
    }
    if (!out.length && board.concepts.length) {
        // "0 references wired" is otherwise silent: the debug panel holds the
        // reason but dies with the page, and a fully frozen board looks exactly
        // like a broken backend (the upload hop is never attempted). Name the
        // gate that stopped each concept where the run is visible.
        const gates = selectionGates(board, chosen.map((item) => item.concept.id));
        console.warn('[SillyAtelier] 0 references wired:',
            gates.map((g) => `"${g.label}" — ${g.gate}`).join('; '));
    }
    recordCall(currentRunId, 'refs', `wired ${out.length} reference(s)`, out.map((item, index) => ({
        picture: index + 1,
        kind: item.concept.kind,
        label: item.concept.label,
        detail_px: item.concept.detail_px,
        uploaded_as: item.name,
        pinned: item.pinned,
    })));
    return out;
}

/**
 * Run the dedicated LLM pass that describes a reference subject. The prompt
 * rebuild replaces the chat array with [bake system instruction, user subject
 * brief], so no chat history or sillyatelier.txt scene preset is in the request.
 * @param {{kind:string,label:string,description?:string}} input
 * @param {any} state
 * @returns {Promise<string>}
 */
async function generateReferenceBakeDescription(input, state) {
    const endPromptRound = beginPromptRound();
    bakeRebuildSpec = { kind: input.kind, label: input.label, description: input.description ?? '' };
    const previousNoThink = noThinkActive;
    noThinkActive = state.no_think_rounds === true;
    try {
        throwIfCancelled();
        const raw = await generateQuietPrompt({ quietPrompt: buildBakeQuietPrompt(input) });
        throwIfCancelled();
        return String(raw ?? '');
    }
    finally {
        bakeRebuildSpec = null;
        noThinkActive = previousNoThink;
        endPromptRound();
    }
}

/**
 * Draw a concept that does not exist yet and put it on the board. One extra
 * generation, at the panel's short side, before the scene runs.
 *
 * A bake is a full ComfyUI generation, so it is recorded like one. When it is
 * started from the board window there is no scene run to belong to, so it opens
 * its own run in the debug log (mode `reference`) — that is what used to be lost:
 * the bake's prompt, graph and output file were recorded against a null run id
 * and silently dropped.
 * @param {string} kind
 * @param {string} label
 * @param {string} description the user's own words for the reference ('' is fine)
 * @param {any} state
 * @param {{llm?: string, filename?: string, saved?: boolean}|null} [prepared]
 *   the slot saved before this image request's prompt (undefined for a bake
 *   started from the board window: that one prepares its own)
 * @returns {Promise<any|null>}
 */
async function bakeConcept(kind, label, description, state, prepared = undefined) {
    const side = optionalNumber(state.short_side);
    if (!side) {
        throw new Error(`a reference for "${label}" has to be drawn first, which needs a size: set Short side`);
    }
    const standalone = !currentRunId;
    const previousRunId = currentRunId;
    const scope = standalone ? '' : `reference "${label}"`;
    if (standalone) {
        currentRunId = beginRun({
            mode: 'reference',
            trigger: `${kind} "${label}"`,
            chat: getContext()?.chatId || getContext()?.name2 || '',
            workflow: state.comfy_workflow,
            refsEnabled: false,
            summary: `reference · ${kind} "${label}"`,
        });
    }
    let baked = false;
    /** @type {any} */
    let handoff = null;
    try {
        // Describe the subject with a dedicated LLM pass by default. The pass
        // has no chat history (see onChatPromptReady), so the model enriches
        // the label instead of replaying the last scene. Any failure or empty
        // reply falls back to the local template, so a bake never dies on it.
        let text = '';
        let source = 'llm';
        if (state.bake_llm !== false) {
            try {
                setStatus(`Reference: describing "${label}"…`, 'busy');
                const raw = await generateReferenceBakeDescription({ kind, label, description }, state);
                recordCall(currentRunId, 'llm', `reference writer reply (${kind} "${label}")`, raw);
                const normalized = normalizeBakePrompt(raw, kind);
                if (!normalized) {
                    throw new Error('the model returned no usable reference description');
                }
                text = normalized;
                recordCall(currentRunId, 'bake', `llm prompt (${kind} "${label}")`, text);
            }
            catch (error) {
                source = 'local';
                const message = error instanceof Error ? error.message : String(error);
                console.warn('[SillyAtelier] reference prompt pass failed; using the local template.', error);
                recordCall(currentRunId, 'llm', `reference prompt pass failed (${kind} "${label}")`, message);
                text = buildLocalBakePrompt({ kind, label, description });
                recordCall(currentRunId, 'bake', `local fallback prompt (${kind} "${label}")`, text);
            }
        }
        else {
            source = 'local';
            text = buildLocalBakePrompt({ kind, label, description });
            recordCall(currentRunId, 'bake', `local prompt (${kind} "${label}")`, text);
        }
        console.log(`[SillyAtelier] bake prompt (${kind} "${label}", ${source}):`, text);
        setStatus(`Reference: drawing "${label}"…`, 'busy');
        const orientation = pickOrientation(text).orientation;
        const run = await runComfy(text, orientation, [], { scope, prepared });
        handoff = run.handoff;
        const result = run.result;
        const baseName = refFileName(chatKey(getContext()?.chatId), kind, label).replace(/\.\w+$/, '');
        if (activeRun?.cancelled) {
            throw new CancelledError();
        }
        if (activeRun && !sameChat(activeRun)) {
            throw new CancelledError('Chat changed while the reference was being drawn.');
        }
        const imagePath = await saveBase64AsFile(result.data, REF_DIR, baseName, result.format);
        recordCall(currentRunId, 'image', 'reference image saved', imagePath);
        const board = readBoard(chat_metadata);
        // Re-drawing a label replaces it: otherwise addConcept dedupes and the
        // fresh image is thrown away while the board keeps the old one.
        const previous = findSame(board, kind, label);
        if (previous) {
            removeConcept(board, previous.id);
        }
        // Record what was actually drawn: the graph uses the panel's short/long
        // sides with the orientation the bake prompt asked for, not a square.
        const long = optionalNumber(state.long_side);
        const portraitBake = orientation === 'portrait';
        const size = long ? [portraitBake ? side : long, portraitBake ? long : side] : null;
        const concept = addConcept(board, {
            kind,
            label,
            image: imagePath,
            origin: 'baked',
            prompt: text,
            seed: optionalNumber(state.seed),
            size,
            detail_px: Math.min(1024, side),
        });
        writeBoard(chat_metadata, board);
        await getContext().saveChat();
        recordCall(currentRunId, 'bake', `reference saved ("${label}")`, {
            path: imagePath, concept,
        });
        setStatus(`Reference "${label}" baked.`, 'done');
        baked = true;
        return concept;
    }
    finally {
        closeVramHandoffLater(handoff);
        if (standalone) {
            endRun(currentRunId, baked ? 'ok' : 'fail');
            currentRunId = previousRunId ?? null;
        }
    }
}

/**
 * The words the picture is actually about: the newest user and character turns.
 * Selection matches board labels against this, not only against the writer's
 * prose, so an object the player just used is not lost when the writer omits it.
 * @returns {string}
 */
function sceneContextText() {
    const chat = getContext()?.chat;
    const parts = [];
    for (let i = (Array.isArray(chat) ? chat.length : 0) - 1; i >= 0 && parts.length < 2; i -= 1) {
        const message = chat[i];
        if (!message || message.is_system) {
            continue;
        }
        const text = String(message.mes || '').trim();
        if (text) {
            parts.unshift(text.slice(0, 2000));
        }
    }
    // A space is enough: the matcher works on word boundaries, not lines.
    return parts.join(' ');
}

/** @type {{element: HTMLElement, refresh: () => void, close: () => void, setStatus: (text: string, phase?: string) => void}|null} */
let boardWindow = null;
/** @type {{element: HTMLElement, refresh: () => Promise<void>|void, close: () => void}|null} */
let globalBoardWindow = null;
/** @type {{element: HTMLElement, refresh: () => void, close: () => void}|null} */
let debugWindow = null;
/** @type {ReturnType<typeof createAtelier>|null} */
let atelier = null;
/** @type {any} */
let composePanel = null;
/** @type {any} */
let boardSectionHandle = null;
/** @type {any} */
let librarySectionHandle = null;
/** @type {any} */
let debugSectionHandle = null;
let settingsSectionBound = false;
let lastStatusText = '';
let lastStatusPhase = 'idle';

/** Sync the Atelier's identity chip with the character this chat draws. */
function syncAtelierIdentity() {
    if (!atelier) return;
    const character = imageCharacter();
    atelier.setIdentity({ name: character?.name || '', avatar: character?.avatar || '' });
}

/**
 * The References section: a scope switch (this chat / all chats) above the
 * embedded board and the read-only all-chats browser.
 * @param {HTMLElement} host
 */
function renderReferencesSection(host) {
    host.innerHTML = `
      <div class="k2a-refs-toolbar k2a-rise">
        <p class="k2a-deck">Draw the places, outfits and objects this chat keeps returning to. Pin any card to force it into the next picture.</p>
        <div class="k2a-seg" role="tablist" aria-label="Reference scope">
          <button type="button" class="k2a-seg-btn is-active" data-k2a-refscope="chat" role="tab" aria-selected="true">${glyph('frames')}<span>This chat</span></button>
          <button type="button" class="k2a-seg-btn" data-k2a-refscope="all" role="tab" aria-selected="false">${glyph('archive')}<span>All chats</span></button>
        </div>
      </div>
      <div class="k2a-refscope" data-k2a-refhost="chat"></div>
      <div class="k2a-refscope" data-k2a-refhost="all" hidden></div>`;

    const chatHost = /** @type {HTMLElement} */ (host.querySelector('[data-k2a-refhost="chat"]'));
    const allHost = /** @type {HTMLElement} */ (host.querySelector('[data-k2a-refhost="all"]'));
    const segButtons = [...host.querySelectorAll('[data-k2a-refscope]')];
    const charName = imageCharacter()?.name ?? '';

    boardWindow = createBoardWindow({
        host: chatHost,
        embedded: true,
        list: () => {
            const board = readBoard(chat_metadata);
            return { concepts: board.concepts, pinned: board.pinned, frozen: board.frozen, charName };
        },
        bake: async ({ kind, label, description }) => {
            if (activeRun) {
                throw new Error('a generation is already running');
            }
            const run = makeRun();
            activeRun = run;
            setComposeBusy(true);
            try {
                return await bakeConcept(kind, label, description, settings());
            }
            finally {
                if (activeRun === run) {
                    activeRun = null;
                }
                setComposeBusy(false);
            }
        },
        remove: async (id) => {
            const board = readBoard(chat_metadata);
            removeConcept(board, id);
            writeBoard(chat_metadata, board);
            await getContext().saveChat();
        },
        pin: async (id, pinned) => {
            const board = readBoard(chat_metadata);
            setPinned(board, id, pinned);
            writeBoard(chat_metadata, board);
            await getContext().saveChat();
        },
        freeze: async (id, frozen) => {
            const board = readBoard(chat_metadata);
            setFrozen(board, id, frozen);
            writeBoard(chat_metadata, board);
            await getContext().saveChat();
        },
        detail: async (id, px) => {
            const board = readBoard(chat_metadata);
            setDetail(board, id, px);
            writeBoard(chat_metadata, board);
            await getContext().saveChat();
        },
        clauseFor: (concept, index) => refClauses([concept], { charName, startIndex: index })[0],
    });

    globalBoardWindow = createGlobalBoardWindow({
        host: allHost,
        embedded: true,
        load: collectAllReferences,
    });

    const setScope = (scope) => {
        const next = scope === 'all' ? 'all' : 'chat';
        for (const btn of segButtons) {
            const on = btn.getAttribute('data-k2a-refscope') === next;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        }
        chatHost.hidden = next !== 'chat';
        allHost.hidden = next !== 'all';
        if (next === 'all') {
            void globalBoardWindow?.refresh?.();
        }
        else {
            boardWindow?.refresh?.();
        }
    };

    host.querySelector('.k2a-seg')?.addEventListener('click', (event) => {
        const btn = event.target instanceof Element ? event.target.closest('[data-k2a-refscope]') : null;
        if (btn) {
            setScope(btn.getAttribute('data-k2a-refscope') || 'chat');
        }
    });

    boardSectionHandle = {
        refresh: () => {
            if (!allHost.hidden) {
                void globalBoardWindow?.refresh?.();
            }
            else {
                boardWindow?.refresh?.();
            }
        },
        close: () => {
            try {
                boardWindow?.close?.();
            }
            catch {
                // already gone
            }
            try {
                globalBoardWindow?.close?.();
            }
            catch {
                // already gone
            }
            boardWindow = null;
            globalBoardWindow = null;
        },
        setScope,
        get element() {
            return boardWindow?.element;
        },
    };
    return boardSectionHandle;
}

/**
 * POST to one of ST's own routes.
 * @param {string} url
 * @param {object} [body]
 */
async function postJson(url, body = {}) {
    const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new Error(`${url} -> ${response.status}`);
    }
    return response.json();
}

const REF_SCAN_CONCURRENCY = 4;

/**
 * Every chat's reference board, grouped by character. Read-only: it reads chat
 * metadata through ST's own routes and never opens a chat to do it. Character
 * scans run through a concurrency pool of 4; `onProgress` is called after each
 * character completes ({done, total: characters, refs, chats}).
 * @param {(progress: {done: number, total: number, refs: number, chats: number}) => void} [onProgress]
 * @returns {Promise<{sections: Array<any>, total: number, chatCount: number}>}
 */
async function collectAllReferences(onProgress) {
    const characters = await postJson('/api/characters/all', { shallow: true });
    const list = Array.isArray(characters) ? characters : [];
    /** @type {number} */
    let total = 0;
    /** @type {number} */
    let chatCount = 0;
    let done = 0;
    const progress = () => {
        try {
            onProgress?.({ done, total: list.length, refs: total, chats: chatCount });
        }
        catch {
            // progress is cosmetic
        }
    };
    progress();
    /** @type {Array<any>} */
    const sections = [];
    await mapPool(list, REF_SCAN_CONCURRENCY, async (character) => {
        try {
            const chats = await postJson('/api/characters/chats', {
                avatar_url: character.avatar,
                metadata: true,
            });
            /** @type {Array<any>} */
            const withRefs = [];
            for (const chat of Array.isArray(chats) ? chats : []) {
                const board = readBoard(chat?.chat_metadata);
                if (!board.concepts.length) {
                    continue;
                }
                withRefs.push({
                    file: chat.file_name,
                    date: chat.last_mes,
                    items: board.concepts,
                    pinned: board.pinned,
                });
                total += board.concepts.length;
                chatCount += 1;
            }
            if (withRefs.length) {
                sections.push({ name: character.name, avatar: character.avatar, chats: withRefs });
            }
        }
        catch (error) {
            console.warn('[SillyAtelier] reference scan failed for', character?.name, error);
        }
        finally {
            done += 1;
            progress();
        }
    });
    sections.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { sections, total, chatCount };
}

/**
 * Open the reference board inside the Atelier.
 * @param {{fromWand?: boolean}} [_opts]
 */
function openBoardWindow(_opts = {}) {
    ensureAtelier().open('references');
    boardSectionHandle?.setScope?.('chat');
    boardWindow?.refresh?.();
    return boardWindow;
}

/**
 * Open the all-chats reference browser (read-only) inside the Atelier.
 */
function openGlobalBoard() {
    ensureAtelier().open('references');
    boardSectionHandle?.setScope?.('all');
    return globalBoardWindow;
}

/** Open the call log inside the Atelier: every request, reply and payload. */
function openDebugWindow() {
    ensureAtelier().open('debug');
    debugWindow?.refresh?.();
    return debugWindow;
}

/**
 * @param {string} prompt image prompt (orientation word first; stripped before Comfy)
 * @param {AbortSignal} signal request cancellation
 * @param {'portrait'|'landscape'} orientation decides short/long side mapping
 * @param {Array<{concept: any, name: string}>|null} [providedRefs] resolved
 *   references; null means "look them up from the prompt text"
 * @param {string} [scope] prefix for the debug-log titles, e.g. `reference "old mill"`
 *   — a bake recorded inside a scene run has to be distinguishable from the scene
 * @param {{progress?: ReturnType<typeof createComfyProgress>|null, loraSelections?: Array<{entry: Record<string, any>, effect?: number}>, seed?: number}} [options]
 *   progress: a ComfyUI follower to start on the submitted graph, so its stage
 *   (text encoder / diffusion steps / VAE) can be shown while the picture is made
 *   loraSelections: curation-round LoRA picks ({entry, effect}) for the
 *   build-time stack; absent or empty means no library tier
 *   seed: explicit seed for this render (Echo takes); absent means the panel's Seed
 */
async function generateComfyImage(prompt, signal, orientation, providedRefs = null, scope = '', options = {}) {
    const tag = scope ? `${scope} · ` : '';
    const state = settings();
    // No defaults, so refuse early with the name of what is missing rather than
    // posting a graph with an empty URL or no workflow.
    requireConfig(state);
    // The orientation word exists only to pick short/long dimensions SillyTavern-side.
    // Strip it here so the image model never sees a literal "portrait" token that
    // would bias every request toward face portraits.
    let comfyPrompt = pickOrientation(prompt).rest || prompt;
    const bridge = /** @type {any} */ (globalThis).characterLora;
    // Identity tokens are rewritten here as well, not only in the writer path:
    // the tool fallback, a hand-edited prompt and any future caller all end up
    // with the token instead of the display name. Idempotent, so the normal path
    // (already rewritten) is a no-op.
    if (bridge?.personaTokens) {
        try {
            const tokens = await bridge.personaTokens([imageCharacter()].filter(Boolean));
            const pass = applyIdentityTokens(comfyPrompt, tokens);
            if (pass.replaced) {
                console.log(`[SillyAtelier] identity tokens rewritten before ComfyUI: ${pass.terms.join(', ')}`);
                recordCall(currentRunId, 'llm', 'identity tokens rewritten (comfy pass)', {
                    replaced: pass.replaced, terms: pass.terms,
                });
            }
            comfyPrompt = pass.prompt;
        } catch (error) {
            console.warn('[SillyAtelier] identity rewrite failed', error);
        }
    }
    // Trigger keywords must reach ComfyUI even though ST's SD_PROMPT_PROCESSING
    // event (which the CharacterLoRA injector hooks) is only emitted by the
    // stock SD extension. Persona tokens normally arrive inline because the
    // prompt was rewritten; anything missing is prepended. Actually-always LoRAs
    // (style roots) contribute their triggers on every picture.
    if (bridge?.entries) {
        try {
            const entries = await bridge.entries(imageCharacter());
            const roots = typeof bridge.rootKeywords === 'function' ? bridge.rootKeywords() : [];
            const keywords = [...roots, ...entries.map((/** @type {any} */ entry) => entry.keyword)].filter(Boolean);
            const joined = prependMissingKeywords(comfyPrompt, keywords, bridge.separator?.() ?? ', ');
            if (joined !== comfyPrompt) {
                console.log(`[SillyAtelier] prepended missing LoRA triggers: ${joined.slice(0, comfyPrompt.length + 80)}`);
            }
            comfyPrompt = joined;
        } catch (error) {
            console.warn('[SillyAtelier] keyword prepend failed', error);
        }
    }
    const workflowText = await fetchWorkflow(state.comfy_workflow);

    let graph;
    try {
        graph = JSON.parse(workflowText);
    }
    catch {
        throw new Error(`Workflow "${state.comfy_workflow}" is not valid JSON.`);
    }

    // Nothing is written into the workflow unless the panel was given a value:
    // no model, no text encoder, no resolution, no step count, no sampler.
    // `prepare()` throws naming the missing setting instead of substituting one.
    const portrait = orientation === 'portrait';
    const shortSide = optionalNumber(state.short_side);
    const longSide = optionalNumber(state.long_side);
    const samplingState = normalizeSampling({
        steps: state.comfy_steps,
        sampler: state.comfy_sampler,
        scheduler: state.comfy_scheduler,
        shift: state.comfy_shift,
        flow: state.comfy_flow,
    });

    const customPlaceholders = new Map(
        (state.comfy_placeholders ?? [])
            .filter((ph) => ph?.find)
            .map((ph) => [`%${ph.find}%`, substituteParams(String(ph.replace ?? ''))]),
    );

    // Concepts already baked for this chat whose label appears in the prompt.
    // No board or no match means no references — nothing is attached by default.
    const refs = providedRefs
        ?? (state.refs_enabled ? await collectReferences(comfyPrompt, state.url) : []);
    // The clauses are directives, not flavour text: the header says so, and each
    // Picture number is the image that is actually attached at that position.
    const directives = refs.length
        ? referenceDirectives(refs.map((r) => r.concept), { charName: await subjectNameFor(imageCharacter()) })
        : '';
    const promptWithClauses = directives ? composePrompt(comfyPrompt, [directives]) : comfyPrompt;
    console.log('[SillyAtelier] prompt sent to ComfyUI:', promptWithClauses.slice(0, 300));

    const refProfile = refs.length ? await resolveRefProfile(state) : null;
    const prepared = prepare(graph, {
        profile: refProfile,
        values: {
            prompt: promptWithClauses,
            // width/height are whatever orientation the picker read; null when
            // the panel is empty, and then a %width% workflow is an error.
            width: portrait ? shortSide : longSide,
            height: portrait ? longSide : shortSide,
            seed: optionalNumber(options.seed) ?? optionalNumber(state.seed),
            steps: samplingState.steps || null,
            sampler: samplingState.sampler || null,
            scheduler: samplingState.scheduler || null,
            shift: samplingState.shift || null,
            flow: samplingState.flow || null,
        },
        overrides: {
            clip_name: optionalText(state.clip_name),
            unet_name: optionalText(state.model_name),
        },
        refs: refs.map((r) => ({ name: r.name, detail: r.concept.detail_px })),
        custom: customPlaceholders,
    });
    if (prepared.applied.length) {
        console.log(`[SillyAtelier] overrides written: ${prepared.applied.join(', ')}`);
    }
    for (const note of prepared.notes) {
        console.warn(`[SillyAtelier] ${note}`);
    }
    if (prepared.refInfo) {
        setStatus(`References wired: ${prepared.refInfo.rewired} image(s).`, 'info');
    }
    recordCall(currentRunId, 'comfy', `${tag}graph ready (${Object.keys(graph).length} nodes)`, {
        workflow: state.comfy_workflow,
        url: state.url,
        overrides: prepared.applied,
        refWiring: prepared.refInfo,
        notes: prepared.notes,
    });
    recordCall(currentRunId, 'comfy', `${tag}prompt sent to ComfyUI`, promptWithClauses);
    recordCall(currentRunId, 'comfy', `${tag}graph json`, graph);

    // Sampler-class override pass (sampling.js): matches KSampler,
    // KSamplerAdvanced, custom samplers and the ModelSampling* nodes by class
    // name, writing only keys the node already declares, so a CFGSampler (no
    // `scheduler` input) never grows an input ComfyUI would reject. Runs after
    // the placeholder swap; both paths land on the same settings values, so a
    // workflow using %steps% placeholders and one with a baked-in number behave
    // identically.
    const overridden = applySamplingSettings(graph, samplingState);
    if (overridden.length) {
        console.log(`[SillyAtelier] sampling overrides: ${overridden.join(', ')}`);
    }
    // An explicit per-take seed (Echo) also lands on sampler nodes that do not
    // use the %seed% placeholder, so every take really gets a different seed.
    const seedOverride = optionalNumber(options.seed);
    if (seedOverride !== null) {
        const seeded = applySeedSetting(graph, seedOverride);
        if (seeded.length) {
            console.log(`[SillyAtelier] seed override: ${seeded.join(', ')} = ${seedOverride}`);
        }
    }

    // Build-time LoRA stack (charlora.js, absorbed from the retired
    // CharacterLoRA extension): always-on roots -> character entries ->
    // library selections from the curation round (options.loraSelections,
    // empty until that round exists). This is the only injection path.
    try {
        const libraryExtra = libraryStackEntries(options.loraSelections ?? [], resolveEntryName);
        const stack = await workflowEntries(imageCharacter(), libraryExtra);
        if (stack.length && applyLoraToWorkflow(graph, stack)) {
            console.log(`[SillyAtelier] LoRA stack injected at build time: ${stack.map((entry) => entry.name).join(', ')}`);
            recordCall(currentRunId, 'comfy', `lora stack injected (${stack.length})`, {
                loras: stack.map((entry) => ({ name: entry.name, weight: entry.weight, keyword: entry.keyword })),
            });
        }
    } catch (error) {
        console.warn('[SillyAtelier] build-time LoRA injection failed', error);
    }

    const workflow = JSON.stringify(graph);
    console.log(`[SillyAtelier] ComfyUI workflow (${state.comfy_workflow}, ${state.url}):`, workflow.slice(0, 400), '…');

    // ComfyUI routes a prompt's per-node events only to the socket whose client
    // id is in the request (`execution.py`: server.client_id = extra_data.client_id),
    // so the follower's id travels with the graph. ST's route forwards this body
    // to /prompt verbatim.
    const clientId = options.progress?.clientId ?? null;
    if (options.progress) {
        options.progress.start(graph);
    }
    const promptBody = comfyPromptBody(graph, clientId);

    const promptResult = await fetch('/api/sd/comfy/generate', {
        method: 'POST',
        headers: getRequestHeaders(),
        signal: signal,
        body: JSON.stringify({
            url: state.url,
            prompt: promptBody,
        }),
    });
    if (!promptResult.ok) {
        const text = await promptResult.text();
        throw new Error(text);
    }
    return await promptResult.json(); // {format, data}
}

/**
 * Full generation: LLM prompt -> ComfyUI workflow -> attach to the turn that
 * generated it (or the chat background for Background mode).
 * @param {string|number} modeKey generation mode
 * @param {string} trigger free-form trigger text
 * @returns {Promise<string>} image path
 */
/** Run id of the picture being produced right now, for the debug log. */
/** @type {string|null} */
let currentRunId = null;

/**
 * The one active run (picture, bake or tool fallback), or null. Replaces the
 * old `busy` boolean: it also carries the chat it started in and the abort
 * controller that cancel / chat-switch use.
 * @typedef {{id: string|null, chatId: string, controller: AbortController, cancelled: boolean}} RunState
 * @type {RunState|null}
 */
let activeRun = null;

/** Overall cap on one ComfyUI render (the fetch would otherwise wait forever). */
const COMFY_TIMEOUT_MS = 10 * 60 * 1000;

/** The extension is switched off. */
class DisabledError extends Error {
    constructor() {
        super('SillyAtelier is disabled.');
        this.name = 'DisabledError';
    }
}

/** Another SillyAtelier run (or prompt round) owns the pipeline. */
class BusyError extends Error {
    constructor(message = 'A SillyAtelier generation is already running.') {
        super(message);
        this.name = 'BusyError';
    }
}

/** Cancelled by the user, by a chat change, or by an abort. */
class CancelledError extends Error {
    constructor(message = 'Cancelled.') {
        super(message);
        this.name = 'CancelledError';
    }
}

/** @returns {string} identity of the chat that is open right now */
function currentChatId() {
    const context = getContext();
    return String(context?.chatId || context?.name2 || '');
}

/** @param {RunState|null} [run] @returns {boolean} false when the user switched chats */
function sameChat(run = activeRun) {
    return !run || !run.chatId || run.chatId === currentChatId();
}

/** @param {string|null} [id] @returns {RunState} */
function makeRun(id = null) {
    return { id, chatId: currentChatId(), controller: new AbortController(), cancelled: false };
}

/**
 * Abort the active run (cancel button, slash command, chat change). The
 * pipeline notices at the next await: the fetch signal aborts, ComfyUI's route
 * interrupts the prompt, and the run ends as `cancelled`.
 * @returns {boolean} true when there was something to cancel
 */
function cancelActiveRun() {
    if (!activeRun) {
        return false;
    }
    activeRun.cancelled = true;
    try {
        activeRun.controller.abort();
    }
    catch {
        // already aborted
    }
    return true;
}

/** @param {RunState|null} [run] */
function throwIfCancelled(run = activeRun) {
    if (run?.cancelled) {
        throw new CancelledError();
    }
}

/**
 * Combine the run signal with an overall timeout (AbortSignal.any where the
 * browser has it; the run signal alone otherwise).
 * @param {AbortSignal} signal
 * @param {number} ms
 */
function withTimeout(signal, ms) {
    const timeout = AbortSignal.timeout(ms);
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal;
}

/**
 * Mark the Compose footer as busy (shows/hides its Cancel button). Safe before
 * the section has ever been rendered.
 * @param {boolean} on
 */
function setComposeBusy(on) {
    composePanel?.setBusy?.(on);
}

/**
 * One line of news: the shared status bar (SillyTavern-GenStatus) when it is
 * there and enabled, a toast otherwise. The panel's own readout
 * (#krea2_gen_status, inside the Krea 2 window) is always updated — that one is
 * this extension's own surface and is not shared.
 * @param {string} text status line
 * @param {'idle'|'busy'|'warn'|'info'|'done'|'fail'} [phase] drives the styling
 */
function setStatus(text, phase = 'busy') {
    const message = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!message) return;
    lastStatusText = message;
    lastStatusPhase = phase;
    const el = document.getElementById('krea2_gen_status');
    if (el) {
        el.textContent = message;
        el.dataset.phase = phase;
    }
    notify(message, phase === 'idle' ? 'info' : phase);
}

// ===================== ComfyUI reachability (status semaphore) =====================
// health.js answers "is ComfyUI there?" through ST's own /api/sd/comfy/ping
// route (a server-side fetch, so ComfyUI's CORS is irrelevant). Every entry
// point refuses to write a prompt for a ComfyUI that is not running, and the
// image tool is unregistered while it is down so the model cannot offer a
// picture nobody can draw. The bottom status bar carries the state.

/**
 * @param {string} url ST route or absolute ComfyUI URL
 * @param {{method?: string, body?: object|null, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, status: number, data: any, error?: string}>}
 */
async function comfyHealthRequest(url, { method = 'GET', body = null, timeoutMs = 5000 } = {}) {
    const target = String(url || '');
    // ST's own routes need its CSRF header; a direct ComfyUI call must stay a
    // simple request or its CORS preflight becomes the failure it reports.
    /** @type {Record<string, string>} */
    const headers = target.startsWith('/') ? getRequestHeaders() : {};
    /** @type {RequestInit} */
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== null) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
    }
    try {
        const response = await fetch(target, init);
        return { ok: response.ok, status: response.status, data: null };
    }
    catch (error) {
        if (init.signal?.aborted) {
            return { ok: false, status: 0, data: null, error: 'timeout' };
        }
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, status: 0, data: null, error: message };
    }
}

const comfyHealth = createComfyHealth({
    request: comfyHealthRequest,
    settings,
    onChange: (next, previous, reason) => applyComfyHealth(next, previous, reason),
});

/**
 * The semaphore moved: keep the tool registration and the status bar honest.
 * @param {string} next
 * @param {string} previous
 * @param {string} [reason]
 */
function applyComfyHealth(next, previous, reason = '') {
    atelier?.setHealth(next === HEALTH_UP ? 'up' : next === HEALTH_DOWN ? 'down' : 'unknown');
    if (next === HEALTH_DOWN) {
        // A model must not offer a picture that cannot be drawn.
        ToolManager.unregisterFunctionTool(TOOL_NAME);
        const where = String(settings().url || '').trim() || '(no ComfyUI URL set)';
        setStatus(`ComfyUI is not running at ${where}${reason ? ` (${reason})` : ''} — image generation is off.`, 'fail');
        console.warn(`[SillyAtelier] ComfyUI unreachable at ${where}${reason ? ` (${reason})` : ''}; the image tool is unregistered.`);
        return;
    }
    if (next === HEALTH_UP) {
        syncToolRegistration();
        if (previous === HEALTH_DOWN) {
            setStatus('ComfyUI is back — image generation is available again.', 'done');
        }
        else {
            console.log('[SillyAtelier] ComfyUI reachable at', String(settings().url || '').trim());
        }
    }
}

/** The error every entry point throws when ComfyUI is not there. */
function comfyDownError() {
    const where = String(settings().url || '').trim() || '(no ComfyUI URL set)';
    const error = new Error(`ComfyUI is not running at ${where} — no prompt was written and no picture was drawn.`);
    error.name = 'ComfyDownError';
    return error;
}

/**
 * Refuse to start when there is nothing to draw into: the panel must be
 * configured (URL + workflow) and ComfyUI must answer. Called BEFORE the writer
 * round, so a dead ComfyUI costs no LLM request and leaves no orphan prompt.
 * `unknown` (a CORS-unreadable answer from an ST without the ping route) is not
 * treated as down — a false refusal would be worse than a late failure.
 */
async function requireComfyUp() {
    requireConfig(settings());
    const state = await comfyHealth.ensureFresh();
    if (state !== HEALTH_DOWN) {
        return;
    }
    // The last answer may be a few seconds old; a user who just started
    // ComfyUI must not be refused because of it. One fresh look when down.
    const again = await comfyHealth.probe();
    if (again === HEALTH_DOWN) {
        const error = comfyDownError();
        setStatus(error.message, 'fail');
        throw error;
    }
}

// ===================== VRAM handoff (llama-swap / Basalt) =====================
// The request sequence lives in vram.js (DOM-free, unit-tested there). The LLM
// and ComfyUI share one 16 GB GPU and are never both resident. Two engines:
//   * llama-swap -> llama-server: save the KV slot -> unload the LLM -> wait for
//     headroom; after the picture, free ComfyUI -> poll -> restore the slot
//     (= wake).
//   * Basalt: /v1/status -> /v1/unload each loaded model -> wait for headroom;
//     after the picture, free ComfyUI -> poll -> /v1/load each model again.
//     Basalt's conversations survive an unload only with
//     --conversation-cache-disk-mib, otherwise the next turn re-prefills.
//
// Two rules the old inline version broke and vram.js now enforces:
//   * the ComfyUI /free leg runs even when no LLM was resident — otherwise
//     ComfyUI keeps ~14 GB and the next chat turn cannot load the LLM;
//   * the free + wake legs run AFTER the picture is attached, so a finished
//     image is never held back by the VRAM dance.

// Server-side relay for browser peers on remote origins (LAN, Tailscale, an
// https page fetching a plain-http loopback service). The router lives in the
// companion SillyTavern server plugin (server-plugin/sillyatelier-relay/,
// needs `enableServerPlugins: true`); the legacy core patch path
// (/api/sd/relay) is still tried so existing installs keep working. When no
// relay answers, every leg falls back to a direct fetch, which only works
// from a loopback-origin page with CORS on the target.
export const RELAY_ROUTES = [
    '/api/plugins/sillyatelier-relay/relay',
    '/api/sd/relay',
];
/** undefined = not probed yet, null = no relay available, string = chosen route. */
let relayRoute;
let relayWarned = false;

/**
 * One POST to a relay route. Returns { missing: true } for Express's own
 * default 404 (the route does not exist), { networkError: true } when the
 * fetch itself failed, otherwise the upstream status and text.
 * @param {string} route
 * @param {object} payload
 * @param {AbortSignal|null} signal
 * @param {number} timeoutMs
 */
async function postToRelay(route, payload, signal, timeoutMs) {
    let relayed = null;
    try {
        relayed = await fetch(route, {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(payload),
            signal: signal ?? AbortSignal.timeout(timeoutMs + 2000),
        });
    }
    catch (error) {
        if (signal?.aborted) {
            throw error;
        }
        return { networkError: true };
    }
    const contentType = relayed.headers.get('content-type') ?? '';
    let text = '';
    try {
        text = await relayed.text();
    }
    catch {
        text = '';
    }
    // Only Express's OWN default 404 ("Cannot POST …", html) means the relay
    // route is missing. An upstream 404 passes through unchanged — llama-swap's
    // plain-text "404 page not found" when the Basalt URL points at it, for
    // instance — and must not flip the sticky flag: one wrong-port probe would
    // otherwise knock every later leg off the relay and onto direct fetches a
    // remote page cannot make.
    const expressDefault404 = relayed.status === 404
        && !contentType.includes('json')
        && (/^\s*Cannot\s+\w+/i.test(text) || /^\s*<!DOCTYPE\s+html/i.test(text));
    if (expressDefault404) {
        return { missing: true };
    }
    return { ok: relayed.ok, status: relayed.status, text };
}

/**
 * Low-level fetch for the VRAM handoff and every other server-side peer leg.
 * Never throws for network or HTTP errors (only a caller abort propagates), so
 * every leg can decide how loud to be about a failure. `headers` carries the
 * Basalt API key when one is set.
 *
 * Tries the SillyTavern relay route(s) first so the legs work from any page
 * origin, then falls back to a direct fetch when no relay is installed.
 * @param {string} url
 * @param {{method?: string, body?: object|null, headers?: Record<string, string>|null, signal?: AbortSignal|null, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, status: number, data: any, error?: string}>}
 */
async function handoffRequest(url, { method = 'GET', body = null, headers = null, signal = null, timeoutMs = 5000 } = {}) {
    // Relay through the ST server first. This page may be opened through a LAN
    // or Tailscale address, where the browser cannot reach the plain-http
    // loopback services (Basalt, ComfyUI) at all — mixed content blocks the
    // fetch before CORS is even consulted — while the ST server process sits on
    // their machine.
    if (relayRoute !== null) {
        const payload = { url, method, body, timeoutMs, headers: headers ?? undefined };
        const routes = relayRoute ? [relayRoute] : RELAY_ROUTES;
        let chosen = null;
        let missingAll = true;
        for (const route of routes) {
            const relayed = await postToRelay(route, payload, signal, timeoutMs);
            if (relayed.networkError) {
                missingAll = false;
                break;
            }
            if (relayed.missing) {
                continue;
            }
            chosen = { route, relayed };
            missingAll = false;
            break;
        }
        if (chosen) {
            relayRoute = chosen.route;
            let data = null;
            try {
                data = JSON.parse(chosen.relayed.text);
            }
            catch {
                data = null;
            }
            return { ok: chosen.relayed.ok, status: chosen.relayed.status, data };
        }
        if (missingAll) {
            // Every candidate answered "route missing": no relay for the rest
            // of this page session. A network error (ST restarting) is not a
            // verdict — the next call probes again.
            relayRoute = null;
        }
        if (relayRoute === null && !relayWarned && typeof window !== 'undefined') {
            relayWarned = true;
            const remote = !['localhost', '127.0.0.1', '[::1]', '::1'].includes(window.location?.hostname || '');
            if (remote || window.location?.protocol === 'https:') {
                setStatus('VRAM handoff: no SillyTavern relay route — install the SillyAtelier server plugin (see README, Relay plugin).', 'warn');
            }
        }
    }
    let response;
    try {
        response = await fetch(url, {
            method,
            headers: { ...(body === null ? {} : { 'Content-Type': 'application/json' }), ...(headers || {}) },
            body: body === null ? undefined : JSON.stringify(body),
            signal: signal ?? AbortSignal.timeout(timeoutMs),
        });
    }
    catch (error) {
        if (signal?.aborted) {
            throw error;
        }
        return { ok: false, status: 0, data: null, error: String(error?.message ?? error) };
    }
    let data = null;
    try {
        data = await response.json();
    }
    catch {
        data = null;
    }
    return { ok: response.ok, status: response.status, data };
}

/**
 * Response-like adapter around handoffRequest so refs.js and the ComfyUI peer
 * reads go through the relay when one is installed, and directly otherwise.
 * @param {string} url
 * @param {{method?: string, signal?: AbortSignal, timeoutMs?: number}} [init]
 */
async function comfyPeerFetch(url, { method = 'GET', signal, timeoutMs = 60000 } = {}) {
    const reply = await handoffRequest(String(url), { method, signal, timeoutMs });
    return { ok: reply.ok, status: reply.status, json: async () => reply.data };
}

/**
 * The reference-encoder profile for this ComfyUI: the class set in Settings
 * (refs_node), or the first candidate node whose /object_info accepts images.
 * @param {any} state
 */
async function resolveRefProfile(state) {
    const explicit = String(state.refs_node || '').trim();
    return await probeComfyForRefs(state.url, {
        fetchImpl: comfyPeerFetch,
        classes: explicit ? [explicit] : undefined,
    });
}

const vramHandoff = createVramHandoff({
    request: handoffRequest,
    settings,
    status: (text, phase) => setStatus(text, /** @type {'idle'|'busy'|'warn'|'info'|'done'|'fail'} */ (phase)),
    log: (...args) => console.log('[SillyAtelier]', ...args),
    warn: (...args) => console.warn('[SillyAtelier]', ...args),
});

/**
 * Phase 0 of the handoff: save the chat's KV slot before anything writes the
 * image prompt. A no-op for Basalt (no slot routes). Called at the top of every
 * image request — see prepare() in vram.js for why the order matters.
 */
function prepareVramSlot() {
    return vramHandoff.prepare(null);
}

/**
 * Phase 1 of the handoff (see vram.js): LLM unload -> VRAM wait.
 * @param {AbortSignal|null} signal
 * @param {{llm?: string, filename?: string, saved?: boolean}|null} [prepared]
 */
function openVramHandoff(signal, prepared = null) {
    return vramHandoff.open(signal, prepared);
}

/**
 * Phase 2: free ComfyUI -> wait -> restore the KV slot. Idempotent.
 * @param {object|null} handoff
 */
function closeVramHandoff(handoff) {
    return vramHandoff.close(handoff);
}

/**
 * Fire-and-forget phase 2, chained so the next image waits for it. Used on the
 * delivery path: the picture reaches the chat first, the VRAM dance follows.
 * @param {object|null} handoff
 */
function closeVramHandoffLater(handoff) {
    return vramHandoff.closeLater(handoff);
}

let runComfyRefreshBridge = null;

/**
 * Run the Comfy leg. Returns the result together with the handoff plan, so the
 * caller can deliver the picture and only then pay for the free/wake legs.
 *
 * `seeds` (Echo) renders the same prompt once per seed, back to back, inside
 * ONE handoff: ComfyUI keeps its models loaded between takes, and the caller
 * closes the handoff only after every take has been attached.
 * @param {string} prompt
 * @param {'portrait'|'landscape'} orientation
 * @param {Array<{concept: any, name: string}>|null} [refs] resolved references
 * @param {{scope?: string, prepared?: {llm?: string, filename?: string, saved?: boolean}|null, loraSelections?: Array<{entry: Record<string, any>, effect?: number}>, seeds?: number[]}} [options]
 *   debug-log title prefix for a reference bake, the slot saved before the
 *   image prompt (undefined = this leg prepares its own, e.g. a standalone
 *   bake), the validated LoRA selections to inject into the workflow, and the
 *   Echo seeds (one render per seed; absent = one render)
 * @returns {Promise<{result: {format: string, data: string}, results: Array<{format: string, data: string}>, handoff: object|null}>}
 */
async function runComfy(prompt, orientation, refs = null, { scope = '', prepared = undefined, loraSelections = undefined, seeds = undefined } = {}) {
    // Abort with the active run (cancel button / chat change) and never wait
    // forever on a hung ComfyUI: the run signal combined with an overall timeout.
    const runSignal = activeRun?.controller?.signal ?? new AbortController().signal;
    const signal = withTimeout(runSignal, COMFY_TIMEOUT_MS);
    // Re-pick the ComfyUI model list at generation time: ComfyUI may boot after
    // the ST page, and the dropdown would otherwise be stuck at the page-load snapshot.
    if (runComfyRefreshBridge) {
        await runComfyRefreshBridge();
    }
    // One more gate here: the writer round can take half a minute, and ComfyUI
    // may have died in between (this also covers standalone bakes).
    await requireComfyUp();
    const slot = prepared === undefined ? await prepareVramSlot() : prepared;
    const handoff = await openVramHandoff(signal, slot);
    // ComfyUI reports its own stage over a WebSocket (text encoder, sampler steps,
    // VAE); until it says something the seconds line stands in for it. A reference
    // bake names itself in the same line (`reference "old mill": …`).
    const prefix = scope ? `${scope.charAt(0).toUpperCase()}${scope.slice(1)}` : 'Image';
    const takeSeeds = Array.isArray(seeds) && seeds.length ? seeds : [undefined];
    const results = [];
    try {
        for (let take = 0; take < takeSeeds.length; take += 1) {
            const label = takeSeeds.length > 1 ? `${prefix} (${take + 1}/${takeSeeds.length})` : prefix;
            // A fresh follower per take: stop() is final for one follower, and
            // each take is a separate ComfyUI prompt.
            const progress = createComfyProgress({
                url: settings().url,
                onStage: (stage) => setStatus(`${label}: ${stage}`, 'busy'),
            });
            const startedAt = Date.now();
            const timer = setInterval(() => {
                if (progress.live && progress.text()) {
                    return; // ComfyUI is telling the truth; do not overwrite it with a clock
                }
                const secs = Math.round((Date.now() - startedAt) / 1000);
                setStatus(`${label}: generating in ComfyUI… ${secs} s`, 'busy');
            }, 1000);
            try {
                const started = performance.now();
                const result = await generateComfyImage(prompt, signal, orientation, refs, scope, {
                    progress,
                    loraSelections,
                    seed: takeSeeds[take],
                });
                /** @type {Record<string, any>} */
                const detail = {
                    ms: Math.round(performance.now() - started),
                    format: result?.format,
                    bytes: result?.data?.length ?? 0,
                };
                if (takeSeeds.length > 1) {
                    detail.take = take + 1;
                    detail.seed = takeSeeds[take];
                }
                recordCall(currentRunId, 'comfy', `${scope ? `${scope} · ` : ''}comfy return`, detail);
                results.push(result);
            }
            finally {
                clearInterval(timer);
                progress.stop();
            }
        }
        return { result: results[results.length - 1], results, handoff };
    }
    catch (error) {
        // Nothing will be delivered, so put the GPU back before the error surfaces.
        await closeVramHandoff(handoff);
        throw error;
    }
}

function makeAttachment(prompt, format, imagePath) {
    return {
        url: imagePath,
        type: format === 'mp4' ? MEDIA_TYPE.VIDEO : MEDIA_TYPE.IMAGE,
        title: prompt,
        source: MEDIA_SOURCE.GENERATED,
    };
}

/**
 * Attach a finished image to a chat message by index.
 * @param {number} index
 * @param {ReturnType<typeof makeAttachment>} attachment
 * @returns {boolean} false when the slot is missing or not a character turn
 */
function attachAttachment(index, attachment) {
    const context = getContext();
    const mes = context.chat[index];
    if (!mes || mes.is_user || mes.is_system) {
        return false;
    }
    mes.extra ??= {};
    mes.extra.media = Array.isArray(mes.extra.media) ? mes.extra.media : [];
    mes.extra.media.push(attachment);
    mes.extra.media_display = MEDIA_DISPLAY.GALLERY;
    mes.extra.media_index = mes.extra.media.length - 1;
    const messageElement = $(`#chat [mesid="${index}"]`);
    if (messageElement.length) {
        appendMediaToMessage(mes, messageElement.first(), SCROLL_BEHAVIOR.ADJUST);
    }
    void context.saveChat();
    setStatus(`Image attached to message ${index + 1}.`, 'done');
    return true;
}

/** Attach to the latest character turn (the turn that spawned the request). */
function attachToLastCharacterTurn(attachment) {
    const context = getContext();
    for (let i = context.chat.length - 1; i >= 0; i -= 1) {
        if (attachAttachment(i, attachment)) {
            return true;
        }
    }
    return false;
}

// A single tap on a dropdown row can reach the handler twice (touchend plus the
// synthetic click, or a fast double-click). The two calls are identical, so the
// second one is swallowed instead of answering with "already running".
let lastPictureRequest = { key: '', at: 0 };

/**
 * @param {number|string} modeKey wand mode
 * @param {any} trigger free text for Free mode, coerced with String()
 * @param {{quietError?: boolean, attachTo?: number|null}} [options]
 *   quietError: the caller has its own fallback and reports the failure itself
 *   attachTo: chat index the picture belongs to (the POV shortcut's message);
 *   falls back to the last character turn when it is not a character message
 */
async function generatePicture(modeKey, trigger, { quietError = false, attachTo = null, toastError = true, throwOnBusy = false, throwOnCancel = false, toolInfo = null } = {}) {
    const state = settings();
    if (state.enabled === false) {
        throw new DisabledError();
    }
    modeKey = Number(modeKey);
    if (Number.isNaN(modeKey)) {
        modeKey = 4;
    }
    trigger = String(trigger ?? '').trim();

    const requestKey = `${modeKey}|${trigger}`;
    const now = performance.now();
    if (activeRun) {
        if (requestKey === lastPictureRequest.key && now - lastPictureRequest.at < 2000) {
            console.log('[SillyAtelier] duplicate request ignored:', requestKey);
            return '';
        }
        if (throwOnBusy) {
            throw new BusyError();
        }
        toastr.warning('A SillyAtelier generation is already running — waiting for it instead of starting a second one.', 'SillyAtelier');
        return '';
    }
    lastPictureRequest = { key: requestKey, at: now };
    const runState = settings();
    const run = makeRun(beginRun({
        mode: modeKey,
        trigger,
        chat: currentChatId(),
        workflow: runState.comfy_workflow,
        refsEnabled: runState.refs_enabled === true,
        summary: `${modeDisplay(modeKey)} · ${trigger.slice(0, 60) || 'no trigger'}`,
    }));
    activeRun = run;
    currentRunId = run.id;
    setComposeBusy(true);
    if (toolInfo) {
        recordCall(currentRunId, 'tool', `text-form tool call picked up (${modeDisplay(modeKey)})`, toolInfo);
    }
    let runOk = false;
    let runCancelled = false;
    console.log(`[SillyAtelier] ${modeDisplay(modeKey)} triggered with "${trigger}"`);

    try {
        // Nothing to draw into? Stop BEFORE the writer round: no prompt is
        // written for a ComfyUI that is down or an unconfigured panel.
        await requireComfyUp();
        throwIfCancelled(run);
        // The writer round below is an ordinary completion and it overwrites
        // slot 0 with the krea2 prompt, so the roleplay KV has to be saved
        // BEFORE it, not after: the restore at the end of the image has to put
        // the chat's own context back, or the next turn re-prefills anyway.
        const preparedSlot = await prepareVramSlot();
        setStatus('Image prompt: asking the chat LLM…');
        const { prompt: imagePrompt, tags, loraSelections } = await generateImagePrompt(modeKey, trigger);
        throwIfCancelled(run);
        const orientation = pickOrientation(imagePrompt).orientation;
        // References resolved (and baked) before the scene so the scene can use them.
        const refs = await prepareReferences(tags, imagePrompt, state, sceneContextText(), preparedSlot);
        throwIfCancelled(run);
        // Echo: one LLM prompt, N ComfyUI renders with distinct seeds inside
        // one VRAM handoff. Background mode sets a single wallpaper, so it stays one take.
        const echoSeedsForRun = state.echo === true && modeKey !== 7
            ? echoSeeds(normalizeEchoCount(state.echo_count), state.seed)
            : undefined;
        const { results, handoff } = await runComfy(imagePrompt, orientation, refs, {
            prepared: preparedSlot,
            loraSelections,
            seeds: echoSeedsForRun,
        });

        // Deliver first, hand the GPU back afterwards: the free + wake legs cost
        // several seconds and the finished picture must not wait for them.
        try {
            if (!sameChat(run)) {
                throw new CancelledError('Chat changed while the picture was rendering.');
            }
            const stamp = humanizedDateTime();
            const imagePaths = [];
            for (let take = 0; take < results.length; take += 1) {
                const result = results[take];
                // Echo takes finish within the same second: a plain timestamp
                // name would make the second save overwrite the first.
                const name = results.length > 1 ? `${stamp}-${take + 1}` : stamp;
                const saved = await saveBase64AsFile(result.data, IMAGE_DIR, name, result.format);
                imagePaths.push(saved);
                console.log(`[SillyAtelier] image saved (${take + 1}/${results.length}):`, saved);
                if (results.length > 1) {
                    recordCall(currentRunId, 'image', `picture saved (take ${take + 1}/${results.length})`, {
                        path: saved, take: take + 1, seed: echoSeedsForRun?.[take],
                    });
                }
                else {
                    recordCall(currentRunId, 'image', 'picture saved', saved);
                }
            }
            const imagePath = imagePaths[imagePaths.length - 1];
            runOk = true;

            // A forced reference is one-shot: it did its job on this picture.
            if (refs.some((ref) => ref.pinned)) {
                const board = readBoard(chat_metadata);
                board.pinned = [];
                writeBoard(chat_metadata, board);
                await getContext().saveChat();
                boardWindow?.refresh();
            }

            if (modeKey === 7) {
                const imgUrl = `url("${encodeURI(imagePath)}")`;
                await eventSource.emit(event_types.FORCE_SET_BACKGROUND, { url: imgUrl, path: imagePath });
                setStatus(`Background set: ${imagePath}`, 'done');
                return imagePath;
            }

            // Every take becomes its own attachment on the same message. All of
            // them are attached before this block returns and the finally below
            // hands the GPU back to the LLM host.
            const attachments = results.map((result, take) => makeAttachment(imagePrompt, result.format, imagePaths[take]));
            const context = getContext();
            // POV shortcut / every-reply switches: the picture belongs to the
            // message whose submenu was used or that asked for it. Anything else
            // (user/system message, no index) falls back to the last character turn.
            let target = -1;
            if (Number.isInteger(attachTo) && attachTo !== null) {
                const mes = context.chat[Number(attachTo)];
                if (mes && !mes.is_user && !mes.is_system) {
                    target = Number(attachTo);
                }
            }
            if (target < 0) {
                for (let i = context.chat.length - 1; i >= 0; i -= 1) {
                    const mes = context.chat[i];
                    if (mes && !mes.is_user && !mes.is_system) {
                        target = i;
                        break;
                    }
                }
            }
            if (target >= 0) {
                for (const attachment of attachments) {
                    attachAttachment(target, attachment);
                }
                if (attachments.length > 1) {
                    setStatus(`${attachments.length} images attached to message ${target + 1}.`, 'done');
                }
            }
            else {
                // No character turn to attach to: fall back to its own message.
                const name = context.groupId ? systemUserName : context.name2;
                const message = {
                    name: name,
                    is_user: false,
                    is_system: false,
                    send_date: getMessageTimeStamp(),
                    mes: imagePrompt,
                    extra: {
                        media: attachments,
                        media_display: MEDIA_DISPLAY.GALLERY,
                        media_index: attachments.length - 1,
                        inline_image: false,
                    },
                };
                context.chat.push(message);
                const messageId = context.chat.length - 1;
                await eventSource.emit(event_types.MESSAGE_RECEIVED, messageId, 'extension');
                context.addOneMessage(message);
                await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, messageId, 'extension');
                await context.saveChat();
                setStatus(attachments.length > 1
                    ? `${attachments.length} images added as their own message ${messageId + 1}.`
                    : `Image added as its own message ${messageId + 1}.`, 'done');
            }

            return imagePath;
        }
        finally {
            closeVramHandoffLater(handoff);
        }
    }
    catch (error) {
        const err = /** @type {any} */ (error);
        const msg = String(err?.message ?? err);
        const cancelled = err?.name === 'CancelledError' || err?.name === 'AbortError' || run.cancelled === true;
        if (cancelled) {
            runCancelled = true;
            recordCall(currentRunId, 'info', 'generation cancelled', msg);
            setStatus('Cancelled.', 'info');
            if (throwOnCancel) {
                throw error;
            }
            return '';
        }
        recordCall(currentRunId, 'error', 'generation failed', msg);
        if (!quietError && toastError) {
            toastr.error(`SillyAtelier generation failed: ${msg}`, 'SillyAtelier');
        }
        setStatus(`Failed: ${msg}`, 'fail');
        throw error;
    } finally {
        endRun(currentRunId, runOk ? 'ok' : runCancelled ? 'cancelled' : 'fail');
        currentRunId = null;
        if (activeRun === run) {
            activeRun = null;
        }
        setComposeBusy(false);
    }
}

// ============================ tool call ============================
// The model itself decides when to draw: when tool calling is enabled, a
// SillyAtelierGenerateImage is exposed to the chat model on every completion.
//
// The tool does NOT talk to ComfyUI directly. ST runs tool handlers while the
// reply is still being generated, so a quiet prompt fired from inside the
// handler would re-enter generation mid-flight. Instead the tool call is turned
// into a *pending request*: as soon as the turn finishes (GENERATION_ENDED) the
// extension runs its normal pipeline — the chat LLM writes the image prompt
// through the quiet prompt (preset + character sheet + recent scene, exactly
// like the wand), then ComfyUI is called and the picture is attached to the
// reply that asked for it.

const TOOL_NAME = 'SillyAtelierGenerateImage';
// Pre-release tool name: accepted when a model copies it from old chat text.
const TOOL_NAMES = [TOOL_NAME, 'Krea2GenerateImage'];
const TOOL_RETRY_MS = 1500;
const TOOL_MAX_RETRIES = 30;

/**
 * Queued picture requests from the model (FIFO, capped). Each item is
 * {subject, mode, info?}; info carries the text-form pickup for the debug log.
 * @type {Array<{subject: string, mode: number, info?: any}>}
 */
const pendingToolRequests = [];
const TOOL_QUEUE_MAX = 3;
let toolRetries = 0;

/**
 * @param {string} subject
 * @param {number} mode
 * @param {any} [info]
 * @returns {boolean} false when it is a duplicate or the queue is full
 */
function queueToolRequest(subject, mode, info = null) {
    const text = String(subject ?? '').trim();
    if (!text) {
        return false;
    }
    if (pendingToolRequests.some((item) => item.subject === text && item.mode === mode)) {
        return false;
    }
    if (pendingToolRequests.length >= TOOL_QUEUE_MAX) {
        return false;
    }
    pendingToolRequests.push({ subject: text, mode, info });
    return true;
}

/**
 * Run the deferred image pipeline for the next tool call: quiet prompt (the
 * chat LLM writes the prompt) -> ComfyUI -> attach. Falls back to drawing the
 * model's own description verbatim when the writer round fails, so a broken
 * chat-completion setup still yields a picture instead of a dead button.
 *
 * Deferred until no reply is being generated and no other run is active:
 * Generate('quiet') would swap the global abort controller and ST's send/stop
 * state out from under the turn the user just started.
 */
async function runPendingToolRequest() {
    if (!pendingToolRequests.length) {
        return;
    }
    if (isGenerating() || activeRun) {
        if ((toolRetries += 1) > TOOL_MAX_RETRIES) {
            toolRetries = 0;
            pendingToolRequests.length = 0;
            toastr.warning('Another reply kept generating — the queued picture was dropped.', 'SillyAtelier');
            setStatus('Image: queued picture dropped (a new reply started).', 'fail');
            return;
        }
        setTimeout(() => { void runPendingToolRequest(); }, TOOL_RETRY_MS);
        return;
    }
    toolRetries = 0;
    const req = pendingToolRequests.shift();
    try {
        setStatus('Image: the model asked for a picture — writing the prompt…', 'busy');
        // The fallback below draws the raw description, so the failing quiet
        // round must not toast "generation failed" first and then succeed anyway.
        await generatePicture(req.mode, req.subject, {
            quietError: true,
            throwOnBusy: true,
            throwOnCancel: true,
            toolInfo: req.info ?? null,
        });
    }
    catch (error) {
        const name = /** @type {any} */ (error)?.name;
        if (name === 'ComfyDownError' || name === 'CancelledError' || name === 'AbortError' || name === 'DisabledError') {
            // Nothing to draw into, or cancelled: retrying with the raw
            // description would fail the same way or resurrect a cancelled picture.
            console.warn(`[SillyAtelier] queued picture dropped (${name}).`);
        }
        else if (name === 'BusyError') {
            // Another run owns the pipeline: keep the request at the front.
            pendingToolRequests.unshift(req);
            setTimeout(() => { void runPendingToolRequest(); }, TOOL_RETRY_MS);
            return;
        }
        else {
            console.warn('[SillyAtelier] tool pipeline fell back to the raw description:', error);
            await runToolFallback(req);
        }
    }
    if (pendingToolRequests.length && !isGenerating()) {
        setTimeout(() => { void runPendingToolRequest(); }, 400);
    }
}

/**
 * Draw the model's own description verbatim, inside a normal run: busy state,
 * cancel, chat-switch guard, debug run and the handoff all behave like any
 * other picture.
 * @param {{subject: string, mode: number}} req
 */
async function runToolFallback(req) {
    if (activeRun) {
        pendingToolRequests.unshift(req);
        return;
    }
    const run = makeRun(beginRun({
        mode: req.mode,
        trigger: req.subject,
        chat: currentChatId(),
        workflow: settings().comfy_workflow,
        refsEnabled: false,
        summary: 'tool fallback · raw description',
    }));
    activeRun = run;
    currentRunId = run.id;
    setComposeBusy(true);
    let ok = false;
    let cancelled = false;
    try {
        const orient = pickOrientation(req.subject);
        const prompt = `${orient.orientation}, ${orient.rest}`;
        const { result, handoff } = await runComfy(prompt, orient.orientation);
        try {
            if (!sameChat(run)) {
                throw new CancelledError('Chat changed while the picture was rendering.');
            }
            const imagePath = await saveBase64AsFile(result.data, IMAGE_DIR, humanizedDateTime(), result.format);
            attachToLastCharacterTurn(makeAttachment(prompt, result.format, imagePath));
            setStatus('Tool image ready (raw description used).', 'done');
            ok = true;
        }
        finally {
            closeVramHandoffLater(handoff);
        }
    }
    catch (hard) {
        const err = /** @type {any} */ (hard);
        const msg = String(err?.message ?? err);
        cancelled = err?.name === 'CancelledError' || err?.name === 'AbortError' || run.cancelled === true;
        recordCall(currentRunId, cancelled ? 'info' : 'error', cancelled ? 'tool fallback cancelled' : 'tool fallback failed', msg);
        if (cancelled) {
            setStatus('Cancelled.', 'info');
        }
        else {
            console.error('[SillyAtelier] tool fallback failed:', hard);
            toastr.error(msg, 'SillyAtelier');
            setStatus(`Tool image failed: ${msg}`, 'fail');
        }
    }
    finally {
        endRun(currentRunId, ok ? 'ok' : cancelled ? 'cancelled' : 'fail');
        currentRunId = null;
        if (activeRun === run) {
            activeRun = null;
        }
        setComposeBusy(false);
    }
}

// The picture is produced by runPendingToolRequest() on GENERATION_ENDED — it
// goes through generatePicture(), which attaches the image to the last
// character turn itself.

// Deferred tool pipeline: the turn that asked for the picture has finished, so
// run the quiet prompt + ComfyUI now (see runPendingToolRequest).
/**
 * Some models do not use the function-calling channel and paste the call JSON
 * into the reply instead ([{"name":"SillyAtelierGenerateImage",…}]). SillyTavern only
 * dispatches real tool_calls, so those calls are inert text; this picks them up
 * from the finished message, strips the JSON out and queues the picture.
 */
const textToolHandled = new Set();

function tryTextToolFallback() {
    if (!settings().tool_call || pendingToolRequests.length || activeRun) {
        return;
    }
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    if (!chat.length) {
        return;
    }
    const index = chat.length - 1;
    const message = chat[index];
    if (!message || message.is_user || message.is_system) {
        return;
    }
    const key = `${context.chatId || context.name2 || ''}|${index}|${message.send_date || ''}`;
    if (textToolHandled.has(key)) {
        return;
    }
    const text = String(message.mes || '');
    if (!TOOL_NAMES.some((name) => text.includes(name))) {
        return;
    }
    const { calls, text: cleaned } = stripTextToolCalls(text, TOOL_NAMES);
    if (!calls.length) {
        return;
    }
    const first = calls[0];
    const mode = Number.isFinite(first.mode) && MODE_BRIEFS[first.mode] !== undefined ? first.mode : 11;
    const info = { index, calls, mode, modeLabel: modeDisplay(mode) };
    if (!queueToolRequest(first.prompt, mode, info)) {
        toastr.warning('The picture queue is full — the text-form call was not queued.', 'SillyAtelier');
        return;
    }
    textToolHandled.add(key);
    if (textToolHandled.size > 500) {
        // Bound the session memory: the oldest key is never needed again.
        const oldest = textToolHandled.values().next().value;
        textToolHandled.delete(oldest);
    }
    console.log('[SillyAtelier] text-form tool call picked up:', first.prompt.slice(0, 120));
    if (cleaned && cleaned !== text) {
        message.mes = cleaned;
        try {
            updateMessageBlock(index, message);
        }
        catch (error) {
            console.warn('[SillyAtelier] could not re-render the stripped message', error);
        }
        void getContext().saveChat?.();
    }
    toastr.info('The model wrote the image call as text — picked it up.', 'SillyAtelier');
    setStatus('Image: queued from a text call…', 'busy');
}

eventSource.on(event_types.GENERATION_ENDED, () => {
    // A real tool call wins; only look at the text form when nothing was queued.
    if (!pendingToolRequests.length) {
        tryTextToolFallback();
    }
    if (!pendingToolRequests.length) {
        return;
    }
    // One tick of slack: GENERATION_ENDED also fires from hideStopButton while
    // the send button is still being released.
    setTimeout(() => { void runPendingToolRequest(); }, 400);
});

function syncToolRegistration() {
    const state = settings();
    // ComfyUI down = no tool. The model must not be offered something that
    // cannot run; applyComfyHealth() re-syncs this when the semaphore moves.
    if (toolRegistrationWanted({ enabled: state.enabled, toolCall: state.tool_call, up: comfyHealth.isUp() })) {
        ToolManager.registerFunctionTool({
            name: TOOL_NAME,
            displayName: 'Generate image',
            // Off while the LoRA curation round owns the registry: the model
            // must select LoRAs there, not queue a second picture.
            shouldRegister: () => !curationActive,
            description: 'Draw a picture of what is happening right now. Describe the moment in plain words (what is happening, who is there, where) — the extension writes the final image prompt itself from the chat and the character card. Also say whether the picture should be taller than wide or wider than tall.',
            parameters: {
                type: 'object',
                properties: {
                    prompt: {
                        type: 'string',
                        description: 'What to draw, in plain words, e.g. "portrait, the dwarf leaning on his pickaxe under a lamplight tunnel arch". Start with the word "portrait" or "landscape".',
                    },
                    mode: {
                        type: 'integer',
                        description: 'Optional framing hint: 0 = the character, 1 = the user, 2 = the whole scene, 3 = raw last message, 4 = the moment in the last message, 5 = face close-up, 7 = the background only (no people), 8 = the scene from the player\'s own eyes. Omit for free-form drawing of your description.',
                    },
                },
                required: ['prompt'],
            },
            action: async (args) => {
                // Visible breadcrumb: a call that never reaches this handler and
                // one that fails silently used to look identical to the user.
                console.log('[SillyAtelier] tool invoked by the model, args:', args);
                const raw = String(args?.prompt ?? args?.subject ?? args?.name ?? '').trim();
                if (!raw) {
                    toastr.error('The tool call carried no prompt argument.', 'SillyAtelier');
                    throw new Error('SillyAtelier image tool: missing prompt argument.');
                }
                const wanted = Number(args?.mode);
                // Free mode: the model's own words become the brief and
                // the chat LLM turns them into the final image prompt.
                const mode = Number.isFinite(wanted) && MODE_BRIEFS[wanted] !== undefined ? wanted : 11;
                if (!queueToolRequest(raw, mode)) {
                    return 'That picture is already queued, or the queue is full — write the reply normally.';
                }
                toastr.info('Picture queued — the prompt is written and drawn when this reply finishes.', 'SillyAtelier');
                setStatus('Image: queued behind the reply…', 'busy');
                // Returning immediately keeps ST free to finish the reply; the
                // heavy work happens on GENERATION_ENDED (runPendingToolRequest).
                return 'Picture queued. It will be attached to this reply automatically — write the reply normally and do not call the tool again.';
            },
        });
    }
    else {
        ToolManager.unregisterFunctionTool(TOOL_NAME);
    }
}

// ============================ LORA CURATION ROUND (P4) ============================
// The writer round runs as a 'quiet' completion and ST's tool pipeline skips
// that type (tool-calling.js: canPerformToolCalls), so a tool-enabled LoRA
// selection round is a separate 'normal' request on the same backend — the KV
// is already warm from the chat. It runs BEFORE the writer, is fully optional
// (settings lora_curation) and degrades silently: any failure leaves the
// writer-only path (Tier-1 census + LoRAs segment) untouched.

/**
 * Set while the curation round owns the tool registry: SillyAtelierListLoras on,
 * SillyAtelierGenerateImage off (the model must not queue a picture from inside the
 * selection round). Both tools gate on this via shouldRegister.
 * @type {boolean}
 */
let curationActive = false;

/**
 * The per-install curated library. Owned here; lora-library.js is pure.
 * @returns {Array<Record<string, any>>}
 */
function readLoraLibrary() {
    const store = /** @type {Record<string, any>} */ (extension_settings)[MODULE_NAME];
    return Array.isArray(store?.lora_library) ? store.lora_library : [];
}

/**
 * Register the Tier-2 listing tool once at init. Its shouldRegister gate keeps
 * it out of every ordinary chat round: it exists only for the curation round.
 */
function registerLoraTools() {
    ToolManager.registerFunctionTool({
        name: LORA_TOOL_NAME,
        displayName: 'List LoRAs',
        description: 'Full detail for LoRAs in the local library (keywords, tags, when/what notes, strength policy). The selection list in the system prompt already carries every LoRA name with its when-rule — call this only when you need more detail to decide, with a subset (category word) or a query (free text).',
        parameters: {
            type: 'object',
            properties: {
                subset: {
                    type: 'string',
                    description: 'Optional category/topic word to filter by, e.g. "nsfw", "pose", "style".',
                },
                query: {
                    type: 'string',
                    description: 'Optional free-text search over names, notes, tags and keywords.',
                },
            },
        },
        shouldRegister: () => curationActive && readLoraLibrary().some((entry) => entry?.enabled !== false),
        action: async (/** @type {any} */ args) => buildToolResultText(readLoraLibrary(), args || {}),
    });
}

/**
 * One tool-enabled selection round. Returns validated selections (possibly
 * empty); never throws past its own catch at the call site.
 * @param {string} sceneText the moment to illustrate (chat context, trimmed)
 * @returns {Promise<Array<{entry: Record<string, any>, effect: number|undefined}>>}
 */
async function runLoraCurationRound(sceneText) {
    const startedAt = Date.now();
    const visible = readLoraLibrary().filter((entry) => entry?.enabled !== false && String(entry?.when || '').trim());
    /** @type {Array<Record<string, any>>} */
    const messages = [
        { role: 'system', content: buildCurationSystemPrompt(buildLorasRule(visible)) },
        {
            role: 'user',
            content: String(sceneText || '').trim()
                ? `The moment to illustrate:\n${String(sceneText).slice(0, 3000)}`
                : 'No chat context is available. Return {"loras":[]}.',
        },
    ];
    curationActive = true;
    // The tool loop needs the plain non-streaming response shape
    // (choices[0].message.tool_calls); streaming is restored whatever happens.
    const oaiAny = /** @type {Record<string, any>} */ (oai_settings);
    const previousStream = oaiAny.stream;
    oaiAny.stream = false;
    try {
        for (let round = 0; round < 3; round += 1) {
            const data = /** @type {any} */ (await sendOpenAIRequest('normal', messages, null));
            const message = data?.choices?.[0]?.message;
            const toolCalls = message?.tool_calls;
            if (!Array.isArray(toolCalls) || !toolCalls.length) {
                const { picks } = parseLorasSegment(String(message?.content || ''));
                const { selections, warnings } = validateLoraSelections(picks, readLoraLibrary());
                for (const warning of warnings) {
                    console.warn(`[SillyAtelier] LoRA curation: ${warning}`);
                }
                recordCall(currentRunId, 'llm', 'curation round', {
                    rounds: round + 1,
                    durationMs: Date.now() - startedAt,
                    picks: picks.length,
                    selections: selections.map((sel) => ({ name: sel.entry?.name, effect: sel.effect })),
                    warnings,
                });
                return selections;
            }
            messages.push({ role: 'assistant', content: message?.content ?? '', tool_calls: toolCalls });
            const { invocations } = await ToolManager.invokeFunctionTools(data);
            for (const invocation of invocations) {
                messages.push({ role: 'tool', tool_call_id: invocation.id, content: String(invocation.result ?? '') });
            }
            // Insurance: a tool_call id without an invocation reply (stealth or
            // crashed formatting) would 400 the next request as dangling.
            for (const call of toolCalls) {
                if (call?.id && !invocations.some((invocation) => invocation.id === call.id)) {
                    messages.push({ role: 'tool', tool_call_id: call.id, content: 'Tool call failed.' });
                }
            }
        }
        console.warn('[SillyAtelier] LoRA curation round hit its 3-round limit without a final answer.');
        recordCall(currentRunId, 'llm', 'curation round', { rounds: 3, durationMs: Date.now() - startedAt, exhausted: true });
        return [];
    } finally {
        curationActive = false;
        /** @type {Record<string, any>} */ (oai_settings).stream = previousStream;
    }
}

// ============================ LORA LIBRARY BOARD (P5) ============================
// The per-install curation surface. The board window itself is pure DOM
// (lora-board-ui.js); everything that touches ST, the network or the settings
// store is injected here: the lora-manager pool scan, in-place entry edits,
// membership-only removal, and the opt-in WHEN drafting (persisted prose +
// name/tags/keywords -> ST backend -> prefilled popup -> user confirms).

/** @type {{element: HTMLElement, refresh: () => void, close: () => void}|null} */
let loraBoardWindow = null;

/**
 * Persist a new library list and refresh the open board.
 * @param {Array<Record<string, any>>} list
 */
function writeLoraLibrary(list) {
    const store = /** @type {Record<string, any>} */ (extension_settings)[MODULE_NAME];
    store.lora_library = list;
    saveSettingsDebounced();
    loraBoardWindow?.refresh();
}

/**
 * The lora-manager discovered pool: every LoRA physically present on the
 * ComfyUI machine. GET /api/lm/loras/list is paginated (page_size capped at
 * 100 server-side), so pages are walked until total_pages says done.
 * @returns {Promise<Array<Record<string, any>>>} raw pool items
 */
async function fetchLoraPool() {
    const base = String(settings().url || '').trim().replace(/\/+$/, '');
    if (!base) {
        throw new Error('set the ComfyUI URL in the panel first — the disk scan goes through lora-manager on that server');
    }
    /** @type {Array<Record<string, any>>} */
    const items = [];
    for (let page = 1; page <= 10; page += 1) {
        const response = await comfyPeerFetch(`${base}/api/lm/loras/list?page=${page}&page_size=100`, { timeoutMs: 60000 });
        if (!response.ok) {
            throw new Error(`lora-manager list failed (HTTP ${response.status || 'network'}) — is comfyui-lora-manager loaded on that ComfyUI? (add LoRAs manually below if it is not installed)`);
        }
        const data = /** @type {any} */ (await response.json());
        items.push(...(Array.isArray(data?.items) ? data.items : []));
        if (page >= (Number(data?.total_pages) || 1)) {
            break;
        }
    }
    return items;
}

/**
 * Opt-in WHEN drafting for one entry (locked 2026-12-15): the persisted
 * lora-manager prose (if any) + name/tags/keywords go to the ST backend as a
 * quiet prompt; the draft prefills an editable popup and is saved ONLY when
 * the user confirms it. The user's own text always wins.
 * @param {string} id
 * @returns {Promise<string|null>} the saved sentence, or null when cancelled
 */
async function draftWhenForEntry(id) {
    if (activeRun || isGenerating()) {
        throw new BusyError('A picture or reply is running — try Draft WHEN when it finishes.');
    }
    const entry = readLoraLibrary().find((candidate) => candidate.id === id);
    if (!entry) {
        throw new Error('that entry is gone');
    }
    let description = '';
    const base = String(settings().url || '').trim().replace(/\/+$/, '');
    if (base && entry.path) {
        try {
            const response = await comfyPeerFetch(`${base}/api/lm/loras/model-description?file_path=${encodeURIComponent(entry.path)}`, { timeoutMs: 15000 });
            if (response.ok) {
                const data = /** @type {any} */ (await response.json());
                if (data?.success) {
                    description = String(data.description || '');
                }
            }
        }
        catch {
            // Prose is a bonus, not a requirement: the draft falls back to
            // name/tags/keywords only.
        }
    }
    const quietPrompt = buildWhenDraftPrompt({
        name: entry.name,
        categories: entry.categories,
        keywords: resolveKeywords(entry).keywords,
        description,
    });
    const endPromptRound = beginPromptRound();
    let draft = '';
    try {
        draft = String((await generateQuietPrompt({ quietPrompt })) || '').trim();
    }
    finally {
        endPromptRound();
    }
    if (!draft) {
        return null;
    }
    const edited = await Popup.show.input(
        `Draft WHEN for "${entry.name}" — edit, then OK to save (Cancel keeps the old text):`,
        '',
        draft,
    );
    if (typeof edited !== 'string' || !edited.trim()) {
        return null;
    }
    const { list } = updateEntry(readLoraLibrary(), id, { when: edited.trim() });
    writeLoraLibrary(list);
    return edited.trim();
}

/**
 * Open (or focus) the LoRA library board.
 */
/**
 * The LoRA library section: mount the embedded board into one section host.
 * @param {HTMLElement} host
 */
function renderLibrarySection(host) {
    loraBoardWindow = createLoraBoardWindow({
        host,
        embedded: true,
        list: () => readLoraLibrary(),
        update: async (/** @type {string} */ id, /** @type {Record<string, any>} */ patch) => {
            const { list } = updateEntry(readLoraLibrary(), id, patch);
            writeLoraLibrary(list);
        },
        remove: async (/** @type {string} */ id) => {
            const { list } = removeFromLibrary(readLoraLibrary(), id);
            writeLoraLibrary(list);
        },
        scan: async () => {
            const pool = await fetchLoraPool();
            const result = rescanLibrary(readLoraLibrary(), pool);
            if (result.updatedIds.length || result.missingIds.length || result.recoveredIds.length) {
                writeLoraLibrary(result.list);
            }
            return {
                candidates: result.newCandidates,
                updated: result.updatedIds.length,
                missing: result.missingIds.length,
                recovered: result.recoveredIds.length,
            };
        },
        add: async (/** @type {Array<Record<string, any>>} */ entries) => {
            let list = readLoraLibrary();
            for (const entry of entries) {
                list = addToLibrary(list, entry).list;
            }
            writeLoraLibrary(list);
        },
        addManual: async (/** @type {{path?: string, keywords?: string, description?: string}} */ input) => {
            const entry = manualEntryFrom(input, resolveEntryName);
            const result = addToLibrary(readLoraLibrary(), entry);
            if (result.added) {
                writeLoraLibrary(result.list);
            }
            return { added: result.added, skipped: result.skipped, entry };
        },
        draftWhen: async (/** @type {string} */ id) => draftWhenForEntry(id),
    });
    librarySectionHandle = loraBoardWindow;
    return loraBoardWindow;
}

/**
 * Open (or focus) the LoRA library inside the Atelier.
 */
function openLoraBoardWindow() {
    ensureAtelier().open('library');
    loraBoardWindow?.refresh?.();
    return loraBoardWindow;
}

/**
 * charlora.js (the character editor's LoRA block) talks to this library owner
 * through window events: Identity tagging writes back to the same store and
 * asks the open board to refresh; the editor's "Library board…" button asks
 * for the board itself. Both are idempotent and cheap.
 */
window.addEventListener('krea2lora:library-changed', () => {
    loraBoardWindow?.refresh();
});
window.addEventListener('krea2lora:open-board', () => {
    openLoraBoardWindow();
});

// ============================ last-message POV shortcut ============================
// The POV mode draws the scene of the last message through the player's own eyes.
// The message actions submenu is its shortcut. It is added to the LAST message
// only: the mode always means "the last message", so a button on an older
// message would promise something it does not do. syncPovButton() is
// idempotent — it clears what it injected and re-adds it for the new last
// message, so it can run on every chat event.
const POV_MODE = 8;

function povButtonHtml() {
    return '<div title="SillyAtelier: POV of the last message" class="mes_button krea2_pov fa-solid fa-camera"></div>';
}

/** Collapse the actions submenu the way ST's own outside-click handler does. */
function closeMessageActions() {
    for (const el of document.querySelectorAll('#chat .extraMesButtons.visible')) {
        el.classList.remove('visible');
        /** @type {HTMLElement} */ (el).style.display = 'none';
    }
    for (const el of document.querySelectorAll('#chat .extraMesButtonsHint')) {
        const hint = /** @type {HTMLElement} */ (el);
        hint.style.display = '';
        hint.style.opacity = '0.3';
    }
}

function syncPovButton() {
    for (const el of document.querySelectorAll('#chat .krea2_pov')) {
        el.remove();
    }
    const state = settings();
    if (!state.enabled || state.pov_button === false) {
        return;
    }
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const index = chat.length - 1;
    const message = chat[index];
    if (!message || message.is_system) {
        return;
    }
    const container = document.querySelector(`#chat .mes[mesid="${index}"] .extraMesButtons`);
    if (!container) {
        return;
    }
    container.insertAdjacentHTML('afterbegin', povButtonHtml());
}

/** Batching chat events into one pass keeps the DOM churn off the render path. */
/** @type {ReturnType<typeof setTimeout>|undefined} */
let povSyncTimer;
function schedulePovButton() {
    clearTimeout(povSyncTimer);
    povSyncTimer = setTimeout(syncPovButton, 60);
}

$(document).on('click', '#chat .krea2_pov', function (e) {
    e.preventDefault();
    e.stopPropagation();
    const mesid = Number($(this).closest('.mes').attr('mesid'));
    closeMessageActions();
    void generatePicture(POV_MODE, '', { attachTo: Number.isInteger(mesid) ? mesid : null }).catch(() => {});
});

for (const type of [
    event_types.USER_MESSAGE_RENDERED,
    event_types.CHARACTER_MESSAGE_RENDERED,
    event_types.MESSAGE_RECEIVED,
    event_types.MESSAGE_SWIPED,
    event_types.MESSAGE_DELETED,
    event_types.MESSAGE_EDITED,
    event_types.CHAT_CHANGED,
    event_types.MORE_MESSAGES_LOADED,
    event_types.GENERATION_ENDED,
]) {
    eventSource.on(type, schedulePovButton);
}

// ---- "Every reply" switches: POV and Scenario (exclusive) --------------------
// The switches live in the Compose panel. This is the part that decides *when*
// to draw; the decision itself — no double draw, no draw for a user line, no
// draw from inside our own quiet prompt, POV or Scenario but never both — lives
// in auto.js and is unit-tested in test/auto.test.mjs.
const AUTO_REPLY_DELAY_MS = 900;
const AUTO_REPLY_RETRY_MS = 1500;
const AUTO_REPLY_MAX_RETRIES = 10;

/** @type {ReturnType<typeof setTimeout>|undefined} */
let autoReplyTimer;
let autoReplyLastKey = '';
let autoReplyRetries = 0;

function scheduleAutoReply(delay = AUTO_REPLY_DELAY_MS) {
    clearTimeout(autoReplyTimer);
    autoReplyTimer = setTimeout(() => { void runAutoReply(); }, delay);
}

async function runAutoReply() {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const index = chat.length - 1;
    const state = settings();
    const mode = autoEveryReplyMode({
        pov: state.pov_every_message === true,
        scenario: state.scenario_every_message === true,
    });
    const verdict = shouldAutoReply({
        enabled: state.enabled,
        everyMessage: mode !== 0,
        busy: activeRun !== null,
        generating: isGenerating(),
        pendingTool: pendingToolRequests.length > 0,
        index,
        message: chat[index],
        lastKey: autoReplyLastKey,
    });
    if (!verdict.fire) {
        // A group turn can still be streaming when GENERATION_ENDED fires.
        if (verdict.reason === 'generating' && autoReplyRetries < AUTO_REPLY_MAX_RETRIES) {
            autoReplyRetries += 1;
            scheduleAutoReply(AUTO_REPLY_RETRY_MS);
        }
        return;
    }
    autoReplyRetries = 0;
    if (!comfyHealth.isUp()) {
        // Nothing to draw into: do not fail (and re-probe) on every reply.
        console.warn('[SillyAtelier] auto picture skipped: ComfyUI is not running.');
        return;
    }
    autoReplyLastKey = verdict.key;
    console.log(`[SillyAtelier] auto ${modeDisplay(mode)} for message ${index}`);
    try {
        // Unattended: the red status bar carries the failure, no toast spam.
        await generatePicture(mode, '', { attachTo: index, quietError: true });
    }
    catch {
        // the status line already shows it
    }
}

/**
 * Flip one of the exclusive "every reply" switches (POV or Scenario). Turning
 * one on turns the other off, so one reply gets exactly one picture.
 * @param {'pov'|'scenario'} kind
 */
function toggleEveryReplySwitch(kind) {
    const now = settings();
    Object.assign(now, toggleEveryReply(now, kind));
    saveSettingsDebounced();
    if (kind === 'scenario' ? now.scenario_every_message === true : now.pov_every_message === true) {
        autoReplyLastKey = '';
        autoReplyRetries = 0;
        scheduleAutoReply(300);
        (/** @type {any} */ (toastr)).info(kind === 'scenario'
            ? 'Every new reply will be drawn as its scenario.'
            : 'Every new reply will be drawn from your own eyes.', 'SillyAtelier');
    }
    else {
        clearTimeout(autoReplyTimer);
        setStatus(`${kind === 'scenario' ? 'Scenario' : 'POV'} every reply: off.`, 'info');
    }
    composePanel?.refresh?.();
}

eventSource.on(event_types.GENERATION_ENDED, () => { scheduleAutoReply(); });
eventSource.on(event_types.CHAT_CHANGED, () => {
    clearTimeout(autoReplyTimer);
    autoReplyLastKey = '';
    autoReplyRetries = 0;
    // A run belongs to the chat it started in: switching chats cancels it, so
    // nothing is attached to, or written into, the wrong chat's history/board.
    if (activeRun && !sameChat(activeRun)) {
        cancelActiveRun();
        setStatus('Chat changed — the running picture was cancelled.', 'info');
    }
});

/**
 * The Compose section — the old wand menu inside the Atelier folio.
 * @param {HTMLElement} host
 */
function renderComposeSection(host) {
    composePanel = createComposePanel({
        host,
        getFlags: () => ({
            pov: settings().pov_every_message === true,
            scenario: settings().scenario_every_message === true,
            echo: settings().echo === true,
            echoCount: normalizeEchoCount(settings().echo_count),
            noThink: settings().no_think_rounds === true,
        }),
        isBusy: () => activeRun !== null,
        onCancel: () => {
            if (cancelActiveRun()) {
                setStatus('Cancelling…', 'info');
            }
        },
        onGenerate: (mode, text) => {
            void generatePicture(mode, text).catch(() => {});
        },
        onEmptyFree: () => {
            (/** @type {any} */ (toastr)).info('Type the description first.', 'SillyAtelier');
        },
        onTogglePov: () => toggleEveryReplySwitch('pov'),
        onToggleScenario: () => toggleEveryReplySwitch('scenario'),
        onToggleEcho: () => {
            const now = settings();
            now.echo = now.echo !== true;
            saveSettingsDebounced();
            setStatus(now.echo
                ? `Echo: on — each draw makes ${normalizeEchoCount(now.echo_count)} takes with different seeds.`
                : 'Echo: off — single pictures again.', 'info');
        },
        onEchoCount: (count) => {
            const now = settings();
            now.echo_count = normalizeEchoCount(count);
            saveSettingsDebounced();
            if (now.echo === true) {
                setStatus(`Echo: ${now.echo_count} take${now.echo_count === 1 ? '' : 's'} per draw.`, 'info');
            }
        },
        onToggleNoThink: () => {
            const now = settings();
            now.no_think_rounds = now.no_think_rounds !== true;
            saveSettingsDebounced();
            setStatus(now.no_think_rounds
                ? 'No-thinking image rounds: on (enable_thinking: false).'
                : 'No-thinking image rounds: off.', 'info');
        },
        onOpenSection: (id) => {
            ensureAtelier().open(id);
        },
    });
    const statusEl = document.getElementById('krea2_gen_status');
    if (statusEl && lastStatusText) {
        statusEl.textContent = lastStatusText;
        statusEl.dataset.phase = lastStatusPhase;
    }
    return composePanel;
}

/**
 * The Debug section: mount the embedded call log.
 * @param {HTMLElement} host
 */
function renderDebugSection(host) {
    debugWindow = createDebugWindow({ host, embedded: true });
    debugSectionHandle = debugWindow;
    return debugWindow;
}

/**
 * The Settings section: insert the full working sheet and bind its controls.
 * @param {HTMLElement} host
 */
function renderSettingsSection(host) {
    if (!settingsSectionBound) {
        settingsSectionBound = buildSettingsSection(host);
        // Character LoRA is bundled: its settings live in this folio's LoRA
        // tab, not as a separate drawer in SillyTavern's extensions menu.
        mountCharloraSettings();
    }
    return { refresh: () => {} };
}

/**
 * Build the one Atelier shell. Every surface of the extension is a section of
 * this window; the registry feeds both the unified folio and the dockable
 * side panel.
 */
function ensureAtelier() {
    if (atelier) {
        return atelier;
    }
    atelier = createAtelier({
        host: document.body,
        sections: [
            { id: 'compose', label: 'Compose', icon: 'quill', eyebrow: 'Image desk', title: 'Compose', render: renderComposeSection },
            { id: 'references', label: 'References', icon: 'frames', eyebrow: 'Visual memory', title: 'Reference board', render: renderReferencesSection },
            { id: 'library', label: 'LoRA Library', icon: 'books', eyebrow: 'Curated tools', title: 'LoRA Library', render: renderLibrarySection },
            { id: 'debug', label: 'Debug', icon: 'braces', eyebrow: 'Inspection', title: 'Call log', render: renderDebugSection },
            { id: 'settings', label: 'Settings', icon: 'dials', eyebrow: 'Setup', title: 'Settings', render: renderSettingsSection, eager: true },
        ],
        state: () => settings(),
        setState: (patch) => {
            Object.assign(settings(), patch);
            saveSettingsDebounced();
        },
        makeDraggable: (win, handle, opts) => makeWindowDraggable({ win, handle, ...opts }),
        anchorSelector: '#sheld',
        title: 'SillyAtelier',
        onOpen: () => {
            syncAtelierIdentity();
            const current = comfyHealth.current();
            atelier?.setHealth(current === HEALTH_UP ? 'up' : current === HEALTH_DOWN ? 'down' : 'unknown');
        },
        onSectionChange: (id) => {
            if (id === 'references') {
                boardSectionHandle?.refresh?.();
            }
            else if (id === 'library') {
                loraBoardWindow?.refresh?.();
            }
            else if (id === 'debug') {
                debugWindow?.refresh?.();
            }
        },
        onLayoutChange: () => {
            syncAtelierIdentity();
        },
        onSkinChange: (skin) => {
            const select = document.getElementById('krea2_gen_skin');
            if (select instanceof HTMLSelectElement) {
                select.value = skin;
            }
        },
    });
    syncAtelierIdentity();
    const current = comfyHealth.current();
    atelier.setHealth(current === HEALTH_UP ? 'up' : current === HEALTH_DOWN ? 'down' : 'unknown');
    return atelier;
}

/** Keep the extensions-menu entry in sync with enabled + wand_visible. */
function syncWandVisibility() {
    const el = document.getElementById('krea2_gen_wand');
    if (!el) return;
    const state = settings();
    el.style.display = state.enabled && state.wand_visible !== false ? '' : 'none';
}

/**
 * The extensions-menu entry. One tap opens the Atelier on Compose (or closes
 * the Atelier when it is already open). ST closes #extensionsMenu on the same
 * tap, which is why the surface is a window in front of the chat and not a
 * popover anchored to the menu row.
 */
function buildWand() {
    if (!document.getElementById('krea2_gen_button')) {
        const menu = document.getElementById('extensionsMenu');
        if (!menu) {
            return;
        }
        menu.insertAdjacentHTML('beforeend', `
            <div id="krea2_gen_wand" class="extension_container k2a-wand">
                <div id="krea2_gen_button" class="list-group-item flex-container flexGap5 k2a-wandrow" title="SillyAtelier — image generation">
                    <span class="extensionsMenuExtensionButton k2a-wandmark" aria-hidden="true">${glyph('quill')}</span>
                    <span class="k2a-wandlabel">Silly<em>Atelier</em></span>
                </div>
            </div>`);
        $('#krea2_gen_button').on('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const shell = ensureAtelier();
            if (shell.isOpen()) {
                shell.close();
            }
            else {
                shell.open('compose');
            }
        });
    }
    syncWandVisibility();
}

function buildSettingsSection(host) {
    if (!host || document.getElementById('krea2_gen_settings_tabs')) {
        return true;
    }
    const state = settings();
    host.insertAdjacentHTML('beforeend', settingsPanelHtml(state));
    // Settings tabs: the folio holds 30+ controls; tabs keep each page
    // scannable. Ids and bindings are untouched — a tab only hides sections.
    // The last active tab is remembered in state.settings_tab.
    const rememberedTab = SETTINGS_TABS.some((t) => t.id === state.settings_tab)
        ? state.settings_tab
        : defaultTab();
    const activateSettingsTab = (/** @type {string} */ id) => {
        for (const btn of document.querySelectorAll('#krea2_gen_settings_tabs .k2a-tab')) {
            const on = btn.getAttribute('data-k2tab') === id;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        }
        for (const panel of host.querySelectorAll('.k2a-tabpanel')) {
            panel.classList.toggle('is-active', panel.getAttribute('data-k2tabpanel') === id);
        }
    };
    document.getElementById('krea2_gen_settings_tabs').addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target.closest('.k2a-tab') : null;
        const id = target?.getAttribute('data-k2tab');
        if (!id || id === state.settings_tab) {
            return;
        }
        state.settings_tab = id;
        activateSettingsTab(id);
        saveSettingsDebounced();
    });
    activateSettingsTab(rememberedTab);


    document.getElementById('krea2_gen_enabled').checked = state.enabled;
    const skinSelect = document.getElementById('krea2_gen_skin');
    if (skinSelect) {
        skinSelect.value = ['flow', 'adaptive'].includes(state.atelier_skin) ? state.atelier_skin : 'editorial';
        skinSelect.addEventListener('change', (e) => {
            const target = /** @type {HTMLSelectElement} */ (e.target);
            const skin = target.value === 'adaptive' ? 'adaptive' : target.value === 'flow' ? 'flow' : 'editorial';
            state.atelier_skin = skin;
            ensureAtelier().setSkin(skin);
            saveSettingsDebounced();
        });
    }
    document.getElementById('krea2_gen_enabled').addEventListener('change', (e) => {
        state.enabled = e.target.checked;
        if (state.enabled) {
            buildWand();
        }
        syncWandVisibility();
        syncPovButton();
        // Disabled means disabled: the image tool is unregistered while off.
        syncToolRegistration();
        saveSettingsDebounced();
    });
    const povToggle = /** @type {HTMLInputElement|null} */ (document.getElementById('krea2_gen_pov_button'));
    if (povToggle) {
        povToggle.checked = state.pov_button !== false;
        povToggle.addEventListener('change', (e) => {
            state.pov_button = /** @type {HTMLInputElement} */ (e.target).checked;
            syncPovButton();
            saveSettingsDebounced();
        });
    }
    document.getElementById('krea2_gen_url').addEventListener('input', (e) => {
        state.url = e.target.value.trim();
        saveSettingsDebounced();
    });
    // A different ComfyUI means different vocabularies: refill on commit rather
    // than on every keystroke.
    document.getElementById('krea2_gen_url').addEventListener('change', () => {
        void populateModelOptions();
        void populateSamplingOptions();
        // A new URL needs a fresh answer now, not at the next poll.
        void comfyHealth.probe();
    });
    document.getElementById('krea2_gen_swap_url').addEventListener('input', (e) => {
        state.swap_url = e.target.value.trim();
        saveSettingsDebounced();
    });
    // '' = auto: a Basalt URL beside no llama-swap URL means Basalt. See
    // resolveEngine() in vram.js, which is what actually decides per generation.
    const engineSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('krea2_gen_engine'));
    if (engineSelect) {
        engineSelect.value = String(state.engine || '');
        engineSelect.addEventListener('change', (e) => {
            state.engine = /** @type {HTMLSelectElement} */ (e.target).value;
            saveSettingsDebounced();
        });
    }
    for (const [id, key] of [
        ['krea2_gen_basalt_url', 'basalt_url'],
        ['krea2_gen_basalt_model', 'basalt_model'],
        ['krea2_gen_basalt_key', 'basalt_key'],
        ['krea2_gen_engine_url', 'engine_url'],
        ['krea2_gen_engine_model', 'engine_model'],
        ['krea2_gen_engine_key', 'engine_key'],
    ]) {
        const input = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
        if (!input) {
            continue;
        }
        input.addEventListener('input', (e) => {
            state[key] = /** @type {HTMLInputElement} */ (e.target).value.trim();
            saveSettingsDebounced();
        });
    }
    const workflowSelect = document.getElementById('krea2_gen_workflow_select');
    const modelSelect = document.getElementById('krea2_gen_model_select');
    const clipSelect = /** @type {HTMLSelectElement} */ (document.getElementById('krea2_gen_clip_select'));
    async function populateClipOptions() {
        const encoders = await listComfyTextEncoders(state.url);
        const current = String(state.clip_name || '');
        const rows = ['<option value="">(leave the workflow\'s encoder)</option>'];
        for (const name of encoders) {
            rows.push(`<option value="${escapeAttr(name)}">${escapeAttr(name)}</option>`);
        }
        if (current && !encoders.includes(current)) {
            rows.push(`<option value="${escapeAttr(current)}">${escapeAttr(current)} (not installed)</option>`);
        }
        clipSelect.innerHTML = rows.join('');
        clipSelect.value = current;
    }

    async function populateWorkflowOptions() {
        let names = await listComfyWorkflows();
        if (!names.includes(state.comfy_workflow)) {
            names = [state.comfy_workflow, ...names];
        }
        workflowSelect.innerHTML = names
            .map((name) => `<option value="${escapeAttr(name)}">${name}</option>`)
            .join('');
        workflowSelect.value = state.comfy_workflow;
    }

    async function populateModelOptions() {
        let models = await listComfyModels(state.url);
        let values = models.map((m) => m.value);
        // Keep a selected model even if the fresh list doesn't echo it back exactly:
        // preserve the user's choice instead of silently resetting it.
        if (state.model_name && !values.includes(state.model_name)) {
            values = [state.model_name, ...values];
            models = [{ value: state.model_name, text: state.model_name }, ...models];
        }
        let options = '<option value="">Default (workflow file)</option>';
        options += models
            .map((m) => `<option value="${escapeAttr(m.value)}">${escapeAttr(m.text)}</option>`)
            .join('');
        modelSelect.innerHTML = options;
        if (state.model_name) {
            modelSelect.value = state.model_name;
        }
    }

    // ---- ComfyUI sampling vocabulary -------------------------------------
    // Two independent sources, because the page and the ST server reach ComfyUI
    // through different paths: /object_info/<node> carries the enum lists plus
    // the AuraFlow `sampling` modes and the shift range (ranked in sampling.js),
    // while ST's own /api/sd/comfy/samplers + /schedulers routes answer the two
    // main lists even when the page's direct call is blocked (ComfyUI started
    // without --enable-cors-header, a mixed-content policy, a firewall on 8188).
    const stepsSelect = document.getElementById('krea2_gen_steps_select');
    const samplerSelect = document.getElementById('krea2_gen_sampler_select');
    const schedulerSelect = document.getElementById('krea2_gen_scheduler_select');
    const flowSelect = document.getElementById('krea2_gen_flow_select');
    const shiftInput = document.getElementById('krea2_gen_shift');

    async function fetchComfyNodeInfo(base, className) {
        try {
            const response = await comfyPeerFetch(`${base}/object_info/${className}`, { timeoutMs: 8000 });
            return response.ok ? await response.json() : null;
        } catch (error) {
            console.log(`[SillyAtelier] /object_info/${className} unreachable from the page: ${error?.message ?? error}`);
            return null;
        }
    }

    async function postComfyRoute(route, base) {
        try {
            const response = await fetch(route, {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ url: base }),
                signal: AbortSignal.timeout(15000),
            });
            return response.ok ? await response.json() : null;
        } catch {
            return null;
        }
    }

    async function fetchSamplingVocab() {
        const base = settings().url.replace(/\/+$/, '');
        const [ks, aura, sd3] = await Promise.all([
            fetchComfyNodeInfo(base, 'KSampler'),
            fetchComfyNodeInfo(base, 'ModelSamplingAuraFlow'),
            fetchComfyNodeInfo(base, 'ModelSamplingSD3'),
        ]);
        const objectInfo = { ...(ks || {}), ...(aura || {}), ...(sd3 || {}) };
        const direct = Boolean(objectInfo.KSampler);
        let samplerNames = [];
        let schedulerNames = [];
        if (!direct) {
            const [samplers, schedulers] = await Promise.all([
                postComfyRoute('/api/sd/comfy/samplers', base),
                postComfyRoute('/api/sd/comfy/schedulers', base),
            ]);
            samplerNames = Array.isArray(samplers) ? samplers : [];
            schedulerNames = Array.isArray(schedulers) ? schedulers : [];
        }
        const vocab = buildSamplingVocab({ objectInfo, samplerNames, schedulerNames });
        console.log(`[SillyAtelier] sampling vocabulary: ${vocab.samplers.length} samplers, ${vocab.schedulers.length} schedulers, ${vocab.flowModes.length} flow modes (${direct ? 'object_info' : 'ST routes'})`);
        return vocab;
    }

    /** Baked sampling values of the selected workflow, shown as the defaults. */
    async function readWorkflowDefaults() {
        try {
            return readWorkflowSampling(JSON.parse(await fetchWorkflow(settings().comfy_workflow)));
        } catch (error) {
            console.log(`[SillyAtelier] workflow sampling defaults unavailable: ${error?.message ?? error}`);
            return readWorkflowSampling({});
        }
    }

    /**
     * `<option>` markup; a saved value ComfyUI no longer offers is kept on top
     * instead of silently resetting the user's choice. Empty value = workflow.
     */
    function selectOptions(values, selected, baked) {
        const list = values.slice();
        if (selected && !list.includes(selected)) {
            list.unshift(selected);
        }
        const options = [`<option value="">Workflow value${baked ? ` (${baked})` : ''}</option>`];
        for (const value of list) {
            options.push(`<option value="${escapeAttr(value)}">${escapeAttr(value)}</option>`);
        }
        return options.join('');
    }

    async function populateSamplingOptions() {
        const [vocab, defaults] = await Promise.all([fetchSamplingVocab(), readWorkflowDefaults()]);
        const state = settings();

        // Steps: ComfyUI declares no step vocabulary (any INT >= 1), so a dense
        // ladder plus the workflow's own value when it is outside the ladder.
        const ladder = defaults.steps && !STEPS_LADDER.includes(defaults.steps)
            ? [...STEPS_LADDER, defaults.steps].sort((a, b) => a - b)
            : STEPS_LADDER;
        const stepsValue = state.comfy_steps ? String(state.comfy_steps) : '';
        stepsSelect.innerHTML = selectOptions(ladder.map(String), stepsValue, defaults.steps);
        stepsSelect.value = stepsValue;

        samplerSelect.innerHTML = selectOptions(vocab.samplers, state.comfy_sampler, defaults.sampler);
        samplerSelect.value = state.comfy_sampler || '';

        schedulerSelect.innerHTML = selectOptions(vocab.schedulers, state.comfy_scheduler, defaults.scheduler);
        schedulerSelect.value = state.comfy_scheduler || '';

        flowSelect.innerHTML = selectOptions(vocab.flowModes, state.comfy_flow, defaults.flow);
        flowSelect.value = state.comfy_flow || '';

        if (vocab.shift) {
            shiftInput.min = String(vocab.shift.min);
            shiftInput.max = String(vocab.shift.max);
            shiftInput.step = String(vocab.shift.step);
        }
        shiftInput.value = state.comfy_shift ? String(state.comfy_shift) : '';
        shiftInput.placeholder = defaults.shift ? `${defaults.shift} (workflow)` : String(vocab.shift?.default ?? 0);
        document.getElementById('krea2_gen_shift_label').textContent = defaults.shift
            ? `Flow shift (workflow: ${defaults.shift})`
            : 'Flow shift (blank = workflow value)';
    }

    workflowSelect.addEventListener('change', (e) => {
        state.comfy_workflow = e.target.value;
        saveSettingsDebounced();
        // The new file's baked steps/sampler/scheduler/shift become the defaults.
        void populateSamplingOptions();
    });
    modelSelect.addEventListener('change', (e) => {
        state.model_name = e.target.value;
        saveSettingsDebounced();
    });
    clipSelect.addEventListener('change', (e) => {
        state.clip_name = /** @type {HTMLSelectElement} */ (e.target).value;
        saveSettingsDebounced();
    });
    const refsNodeInput = /** @type {HTMLInputElement|null} */ (document.getElementById('krea2_gen_refs_node'));
    if (refsNodeInput) {
        refsNodeInput.value = String(state.refs_node || '');
        refsNodeInput.addEventListener('input', (e) => {
            state.refs_node = /** @type {HTMLInputElement} */ (e.target).value.trim();
            saveSettingsDebounced();
        });
    }
    document.getElementById('krea2_gen_short_side').addEventListener('input', (e) => {
        const value = optionalNumber(/** @type {HTMLInputElement} */ (e.target).value);
        state.short_side = value === null ? '' : clamp(value, 256, 2048);
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_long_side').addEventListener('input', (e) => {
        const value = optionalNumber(/** @type {HTMLInputElement} */ (e.target).value);
        state.long_side = value === null ? '' : clamp(value, 256, 2048);
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_seed').addEventListener('input', (e) => {
        const value = optionalNumber(/** @type {HTMLInputElement} */ (e.target).value);
        state.seed = value === null ? '' : Math.trunc(value);
        saveSettingsDebounced();
    });
    stepsSelect.addEventListener('change', (e) => {
        state.comfy_steps = clamp(parseInt(e.target.value, 10) || 0, 0, 150);
        saveSettingsDebounced();
    });
    samplerSelect.addEventListener('change', (e) => {
        state.comfy_sampler = e.target.value;
        saveSettingsDebounced();
    });
    schedulerSelect.addEventListener('change', (e) => {
        state.comfy_scheduler = e.target.value;
        saveSettingsDebounced();
    });
    flowSelect.addEventListener('change', (e) => {
        state.comfy_flow = e.target.value;
        saveSettingsDebounced();
    });
    shiftInput.addEventListener('input', (e) => {
        const value = Number.parseFloat(e.target.value);
        state.comfy_shift = Number.isFinite(value) && value > 0 ? Math.min(value, 100) : 0;
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_context').addEventListener('input', (e) => {
        state.context_count = clamp(parseInt(e.target.value, 10) || 0, 0, 50);
        saveSettingsDebounced();
    });
    const characterToggle = /** @type {HTMLInputElement} */ (document.getElementById('krea2_gen_character'));
    characterToggle.checked = state.include_character !== false;
    characterToggle.addEventListener('change', (e) => {
        state.include_character = /** @type {HTMLInputElement} */ (e.target).checked;
        saveSettingsDebounced();
    });
    const refsToggle = /** @type {HTMLInputElement} */ (document.getElementById('krea2_gen_refs'));
    refsToggle.checked = state.refs_enabled === true;
    refsToggle.addEventListener('change', (e) => {
        state.refs_enabled = /** @type {HTMLInputElement} */ (e.target).checked;
        saveSettingsDebounced();
    });
    const bakeLlmToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('krea2_gen_bake_llm'));
    if (bakeLlmToggle) {
        bakeLlmToggle.checked = state.bake_llm !== false;
        bakeLlmToggle.addEventListener('change', (e) => {
            state.bake_llm = /** @type {HTMLInputElement} */ (e.target).checked;
            saveSettingsDebounced();
        });
    }
    const identityToggle = /** @type {HTMLInputElement} */ (document.getElementById('krea2_gen_identity_llm'));
    identityToggle.checked = state.identity_llm === true;
    identityToggle.addEventListener('change', (e) => {
        state.identity_llm = /** @type {HTMLInputElement} */ (e.target).checked;
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_edit').checked = !!state.edit_prompt;
    document.getElementById('krea2_gen_edit').addEventListener('change', (e) => {
        state.edit_prompt = e.target.checked;
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_custom').checked = !!state.use_custom;
    document.getElementById('krea2_gen_custom').addEventListener('change', (e) => {
        state.use_custom = e.target.checked;
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_toolcall').checked = !!state.tool_call;
    document.getElementById('krea2_gen_toolcall').addEventListener('change', (e) => {
        state.tool_call = e.target.checked;
        syncToolRegistration();
        if (state.tool_call && comfyHealth.current() === HEALTH_DOWN) {
            setStatus('ComfyUI is unreachable — the image tool stays off until it answers.', 'warn');
        }
        if (state.tool_call && !ToolManager.isToolCallingSupported()) {
            toastr.info('Tool enabled, but the chat backend does not advertise tool calling yet. Turn on "Tools/function calling" in the chat completion settings (or pick a backend that supports it) for the model to actually see it.', 'SillyAtelier');
        }
        saveSettingsDebounced();
    });
    /** @type {HTMLInputElement} */ (document.getElementById('krea2_gen_loracuration')).checked = !!state.lora_curation;
    document.getElementById('krea2_gen_loracuration')?.addEventListener('change', (e) => {
        const input = /** @type {HTMLInputElement} */ (e?.target);
        state.lora_curation = input?.checked === true;
        if (state.lora_curation && !readLoraLibrary().length) {
            (/** @type {any} */ (toastr)).info('The curation round needs a non-empty library — open "LoRA library…" and scan the disk first. Until then pictures fall back to the writer-only path.', 'SillyAtelier');
        }
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_instruction').value = state.instruction || '';
    document.getElementById('krea2_gen_instruction').addEventListener('input', (e) => {
        state.instruction = e.target.value;
        saveSettingsDebounced();
    });
    document.getElementById('krea2_gen_refresh_lists').addEventListener('click', async () => {
        await Promise.all([populateWorkflowOptions(), populateModelOptions(), populateClipOptions(), populateSamplingOptions()]);
        const count = (id) => document.getElementById(id).querySelectorAll('option[value!=""]').length;
        (/** @type {any} */ (toastr)).info(`ComfyUI: ${count('krea2_gen_model_select')} models, ${count('krea2_gen_clip_select')} text encoders, ${count('krea2_gen_sampler_select')} samplers, ${count('krea2_gen_scheduler_select')} schedulers, ${count('krea2_gen_flow_select')} flow modes, ${count('krea2_gen_workflow_select')} workflows. Zero samplers means the URL is wrong or ComfyUI is down.`, 'SillyAtelier');
    });
    /** @type {HTMLElement} */ (document.getElementById('krea2_gen_open_board')).addEventListener('click', () => openGlobalBoard());
    /** @type {HTMLElement} */ (document.getElementById('krea2_gen_open_lora_board')).addEventListener('click', () => openLoraBoardWindow());
    /** @type {HTMLElement} */ (document.getElementById('krea2_gen_open_debug')).addEventListener('click', () => openDebugWindow());
    eventSource.on(event_types.CHAT_CHANGED, () => { syncAtelierIdentity(); boardSectionHandle?.refresh?.(); });
    void populateWorkflowOptions();
    void populateModelOptions();
    void populateClipOptions();
    void populateSamplingOptions();
    // Generation-time model refresh handle (runComfy re-picks before each image).
    runComfyRefreshBridge = populateModelOptions;
    // ComfyUI may boot after the ST page; without this the model and sampling
    // dropdowns stick at empty until you happen to click refresh. Retry while
    // ComfyUI answers nothing.
    void (async () => {
        for (let attempt = 0; attempt < 4; attempt += 1) {
            await new Promise((wake) => setTimeout(wake, 4000));
            if ((await listComfyModels(state.url)).length > 0) {
                void populateModelOptions();
                void populateSamplingOptions();
                return;
            }
        }
    })();
    document.getElementById('krea2_gen_reload').addEventListener('click', async () => {
        const text = await fetchShippedInstruction();
        if (text) {
            shippedInstruction = text;
            toastr.info('System preset reloaded from sillyatelier.txt.', 'SillyAtelier');
        }
    });
    return true;
}

function buildSettingsPanel() {
    if (document.getElementById('krea2_gen_panel')) {
        return true;
    }
    // ST's standard extension-settings block; the stock stable-diffusion
    // extension's #sd_container is not required (and may be absent/disabled).
    const host = document.getElementById('extensions_settings')
        || document.getElementById('extensions_settings2');
    if (!host) {
        return false;
    }
    let container = document.getElementById('krea2_gen_container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'krea2_gen_container';
        container.className = 'extension_container';
        host.appendChild(container);
    }
    // Plain SillyTavern drawer: the header and buttons are styled by the
    // active ST theme, exactly like the stock extensions' own settings.
    container.insertAdjacentHTML('beforeend', `
        <div id="krea2_gen_panel" class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>SillyAtelier</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="flex-container flexGap5">
                    <button type="button" id="krea2_gen_sd_open" class="menu_button">Open Atelier</button>
                    <button type="button" id="krea2_gen_sd_settings" class="menu_button">Settings</button>
                </div>
            </div>
        </div>`);
    document.getElementById('krea2_gen_sd_open')?.addEventListener('click', () => ensureAtelier().open('compose'));
    document.getElementById('krea2_gen_sd_settings')?.addEventListener('click', () => ensureAtelier().open('settings'));
    return true;
}

/**
 * The SillyAtelier drawer lives in SillyTavern's extension-settings block
 * (#extensions_settings, falling back to #extensions_settings2). If this
 * module happens to run before that markup exists, retry instead of losing
 * the drawer for the session.
 */
function scheduleSettingsPanel() {
    if (buildSettingsPanel()) {
        return;
    }
    let attempts = 0;
    const timer = setInterval(() => {
        if (buildSettingsPanel() || attempts++ >= 20) {
            clearInterval(timer);
        }
    }, 500);
}

// ============================ status bar ============================
// The line above the chat input is not this extension's any more: it belongs to
// SillyTavern-GenStatus (window.STStatus), which arbitrates every writer and
// falls back to the caller's own toasts. src/notify.js is the only thing this
// pipeline touches; there is no bar element to build here.

// ============================ SLASH COMMAND ============================

function registerCommand() {
    const runPicture = async (args, value) => {
        const state = settings();
        if (!state.enabled) {
            toastr.warning('SillyAtelier generation is disabled.', 'SillyAtelier');
            return '';
        }
        try {
            const mode = args?.mode !== undefined ? Number(args.mode) : 11;
            // The pipeline reports its own errors: toastError false avoids a
            // second identical toast from the catch below.
            const result = await generatePicture(mode, value ?? '', { toastError: false, throwOnCancel: true });
            return result ? 'done' : '';
        } catch (error) {
            const name = /** @type {any} */ (error)?.name;
            if (name === 'BusyError' || name === 'CancelledError' || name === 'AbortError') {
                return '';
            }
            toastr.error(String(error?.message ?? error), 'SillyAtelier');
            return '';
        }
    };
    const pictureCommand = (name) => SlashCommand.fromProps({
        name,
        callback: runPicture,
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Free-mode description of the picture to generate',
                type: ARGUMENT_TYPE.STRING,
            }),
        ],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'mode',
                description: 'Generation mode (0-7, 11=free)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                isRequired: false,
            }),
        ],
        helpString: 'Generate a picture via the SillyAtelier pipeline: <mode> = generation mode, argument = free-mode description.',
    });
    // Primary name plus the pre-release alias (/gen_krea2, /gen_krea2_cancel).
    for (const name of ['sillyatelier', 'gen_krea2']) {
        SlashCommandParser.addCommandObject(pictureCommand(name));
    }
    const cancel = async () => (cancelActiveRun() ? 'cancelling' : 'nothing to cancel');
    for (const name of ['sillyatelier_cancel', 'gen_krea2_cancel']) {
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name,
            callback: cancel,
            helpString: 'Cancel the SillyAtelier picture that is currently being made.',
        }));
    }
}

// ============================ INIT ============================

/**
 * Pre-release data migration (ex Krea2Gen / krea2refs names). The relay
 * plugin owns the filesystem side (folders, chat JSONL, settings.json); when
 * the plugin is absent the extension's read aliases keep legacy data working
 * and nothing is moved.
 */
async function migrateLegacyData() {
    try {
        const response = await fetch('/api/plugins/sillyatelier-relay/migrate', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
        });
        if (!response.ok) {
            return;
        }
        const contentType = response.headers.get('content-type') ?? '';
        if (!contentType.includes('json')) {
            return;
        }
        const summary = await response.json();
        if (summary?.changed) {
            console.log('[SillyAtelier] pre-release data migrated:', summary);
            (/** @type {any} */ (toastr)).info('Pre-release files and chats were migrated to the SillyAtelier names — reload the page if an older picture stops showing.', 'SillyAtelier');
        }
    }
    catch {
        // Plugin absent: legacy read aliases cover the old data.
    }
}

// Third-party extensions execute at top level (same as SillyTavern-Krea2Prompts):
// init runs on module load; page reload happens on enable/disable toggles.
async function init() {
    settings();
    void migrateLegacyData();
    shippedInstruction = (await fetchShippedInstruction()).trim();
    if (!shippedInstruction) {
        console.warn('[SillyAtelier] sillyatelier.txt is missing or empty; generation will refuse until the preset is loaded.');
    }
    else {
        console.log('[SillyAtelier] system preset loaded from sillyatelier.txt:', shippedInstruction.slice(0, 60), '…');
    }
    ensureAtelier();
    scheduleSettingsPanel();
    if (settings().enabled) {
        buildWand();
    }
    schedulePovButton();
    // ComfyUI may already be down: probe now and keep probing, so the tool is
    // never registered against a dead server. applyComfyHealth() syncs the
    // registration once the first answer arrives.
    comfyHealth.start();
    if (settings().tool_call) {
        syncToolRegistration();
    }
    // Registered once; its shouldRegister gate keeps it invisible outside the
    // LoRA curation round (see LORA CURATION ROUND above).
    registerLoraTools();
    registerCommand();
    saveSettingsDebounced();
}

// Third-party modules execute at load; call init ourselves (the old
// SillyTavern-Krea2Prompts ran top-level for the same reason).
void init();
