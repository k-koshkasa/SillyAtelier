/**
 * atelier.js — the Krea 2 Atelier shell.
 *
 * One section registry, two layout modes (the Megumin-suite concept: the
 * extension is a window in front of the chat, not a popover hanging off the
 * wand menu):
 *
 *   unified   a centred paper folio over a warm scrim; only × / Escape / scrim
 *             dismiss it.
 *   side      the same folio docked into the empty margin beside the chat
 *             (#sheld), no scrim, chat stays usable. Dragging its header
 *             floats it anywhere; a dock button snaps it back beside the chat.
 *
 * The shell is pure DOM (no SillyTavern imports) so a harness can load it
 * standalone. Panels are hosted, never positioned: every surface of the
 * extension renders into a section host.
 */

import { glyph } from './glyphs.js';
import { deriveAdaptivePalette, ADAPTIVE_VAR_NAMES } from './adaptive-skin.js';
import { detectEdgeSnap } from './window-drag.js';

export const ATELIER_LAYOUTS = ['unified', 'side'];
export const ATELIER_DEFAULT_LAYOUT = 'unified';
export const ATELIER_SKINS = ['editorial', 'flow', 'adaptive'];
export const ATELIER_DEFAULT_SKIN = 'editorial';
export const ATELIER_SIDES = ['left', 'right'];
export const ATELIER_DEFAULT_SIDE = 'right';

/** @param {any} value @returns {'unified'|'side'} */
export function normalizeAtelierLayout(value) {
    const text = String(value ?? '');
    return ATELIER_LAYOUTS.includes(text) ? /** @type {'unified'|'side'} */ (text) : ATELIER_DEFAULT_LAYOUT;
}

/** @param {any} value @returns {'editorial'|'flow'|'adaptive'} */
export function normalizeAtelierSkin(value) {
    const text = String(value ?? '');
    return ATELIER_SKINS.includes(text) ? /** @type {'editorial'|'flow'|'adaptive'} */ (text) : ATELIER_DEFAULT_SKIN;
}

/** @param {any} value @returns {'left'|'right'} */
export function normalizeAtelierSide(value) {
    const text = String(value ?? '');
    return ATELIER_SIDES.includes(text) ? /** @type {'left'|'right'} */ (text) : ATELIER_DEFAULT_SIDE;
}

/** Where the SillyTavern theme stores the colours the adaptive skin derives from. */
const ST_THEME_VARS = {
    bodyColor: '--SmartThemeBodyColor',
    blurTint: '--SmartThemeBlurTintColor',
    quoteColor: '--SmartThemeQuoteColor',
    emColor: '--SmartThemeEmColor',
    borderColor: '--SmartThemeBorderColor',
    shadowColor: '--SmartThemeShadowColor',
    underlineColor: '--SmartThemeUnderlineColor',
};

/**
 * Read the active theme's colour variables off the live DOM. ST writes them
 * inline on <html> when a theme or a colour picker changes.
 * @returns {Record<string,string>}
 */
function readStThemeVars() {
    /** @type {Record<string,string>} */
    const theme = {};
    if (typeof getComputedStyle !== 'function') {
        return theme;
    }
    const styles = [getComputedStyle(document.documentElement)];
    if (document.body) {
        styles.push(getComputedStyle(document.body));
    }
    for (const [key, prop] of Object.entries(ST_THEME_VARS)) {
        let value = '';
        for (const style of styles) {
            value = style.getPropertyValue(prop).trim();
            if (value) {
                break;
            }
        }
        theme[key] = value;
    }
    return theme;
}

/**
 * The rectangle of the column beside the chat, mirroring #sheld's rect.
 * Returns null when the remaining margin is too narrow to host the panel.
 * `side` picks the margin: right of the chat (default) or left of it.
 *
 * @param {{anchor: {left:number,right:number,top:number,bottom:number}|null,
 *          viewportWidth:number, viewportHeight:number,
 *          padding?:number, minGap?:number, width?:number, height?:number|null,
 *          side?:'left'|'right'}} input
 * @returns {{left:number,top:number,width:number,height:number}|null}
 */
export function computeDockRect({
    anchor,
    viewportWidth,
    viewportHeight,
    padding = 14,
    minGap = 280,
    width = 420,
    height = null,
    side = 'right',
} = {}) {
    if (!anchor || !Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight)) {
        return null;
    }
    const onLeft = normalizeAtelierSide(side) === 'left';
    let left;
    let gap;
    if (onLeft) {
        left = Math.round(padding);
        gap = Math.round(anchor.left - padding * 2);
        if (gap < minGap) {
            return null;
        }
    }
    else {
        left = Math.round(anchor.right + padding);
        gap = Math.round(viewportWidth - left - padding);
        if (gap < minGap) {
            return null;
        }
    }
    const w = Math.max(280, Math.min(width, gap));
    if (onLeft) {
        // Align the panel's right edge with the chat's left edge.
        left = Math.max(padding, Math.round(anchor.left - padding - w));
    }
    const top = Math.max(10, Math.round(anchor.top));
    const maxHeight = Math.max(280, Math.round(viewportHeight - top - 10));
    const anchorHeight = Math.round(anchor.bottom - anchor.top);
    const baseHeight = anchorHeight > 260 ? Math.min(maxHeight, anchorHeight) : maxHeight;
    const wantedHeight = height != null && Number.isFinite(Number(height)) ? Number(height) : null;
    const h = wantedHeight !== null ? Math.max(280, Math.min(wantedHeight, maxHeight)) : baseHeight;
    return { left, top, width: w, height: h };
}

/**
 * Fallback when there is no margin to dock into (a full-width chat, a phone):
 * a sheet against the chosen viewport edge that still leaves a sliver of the
 * chat visible.
 *
 * @param {{viewportWidth:number, viewportHeight:number, padding?:number, width?:number, height?:number|null, side?:'left'|'right'}} input
 */
export function fallbackSideRect({
    viewportWidth,
    viewportHeight,
    padding = 10,
    width = 420,
    height = null,
    side = 'right',
} = {}) {
    const vw = Number.isFinite(viewportWidth) ? viewportWidth : 1024;
    const vh = Number.isFinite(viewportHeight) ? viewportHeight : 768;
    const w = Math.max(260, Math.min(width, vw - padding * 2));
    const wantedHeight = height != null && Number.isFinite(Number(height)) ? Number(height) : null;
    const h = wantedHeight !== null
        ? Math.max(280, Math.min(wantedHeight, vh - padding * 2))
        : Math.max(280, vh - padding * 2);
    const left = normalizeAtelierSide(side) === 'left'
        ? padding
        : Math.max(padding, Math.round(vw - w - padding));
    return {
        left,
        top: padding,
        width: w,
        height: h,
    };
}

/**
 * Camera-anchored rect for the unified shell on phones.
 *
 * ST transforms <html>, so the fixed shell positions against html's box
 * instead of the camera. The CSS base rule centres with vw/dvh units, which
 * is correct while the camera coincides with the layout viewport. When the
 * two diverge (phone keyboard, visual-viewport pan) this computes the rect
 * that puts the shell exactly over the visible camera, mirroring the media
 * query geometry: full bleed at <=760px wide, 10px inset from 761-1000px.
 *
 * Returns null when no anchoring is needed (camera == layout viewport, or
 * the visual viewport is unavailable) so the stylesheet stays in charge.
 *
 * @param {object} options
 * @param {number} options.viewportWidth
 * @param {number} options.viewportHeight
 * @param {{ width?: number, height?: number, offsetLeft?: number, offsetTop?: number } | null} [options.visualViewport]
 * @param {number} [options.minWidth]
 * @param {number} [options.minHeight]
 * @returns {{ left: number, top: number, width: number, height: number } | null}
 */
export function computeUnifiedCameraRect({
    viewportWidth,
    viewportHeight,
    visualViewport = null,
    minWidth = 240,
    minHeight = 240,
}) {
    const vw = Number.isFinite(viewportWidth) ? viewportWidth : 0;
    const vh = Number.isFinite(viewportHeight) ? viewportHeight : 0;
    if (!visualViewport || vw <= 0 || vh <= 0) {
        return null;
    }
    const offX = Number.isFinite(visualViewport.offsetLeft) ? visualViewport.offsetLeft : 0;
    const offY = Number.isFinite(visualViewport.offsetTop) ? visualViewport.offsetTop : 0;
    const vvW = Number.isFinite(visualViewport.width) ? visualViewport.width : vw;
    const vvH = Number.isFinite(visualViewport.height) ? visualViewport.height : vh;
    const differs = Math.abs(vvW - vw) > 0.5
        || Math.abs(vvH - vh) > 0.5
        || Math.abs(offX) > 0.5
        || Math.abs(offY) > 0.5;
    if (!differs) {
        return null;
    }
    const inset = vw <= 760 ? 0 : 10;
    return {
        left: Math.round(offX) + inset,
        top: Math.round(offY) + inset,
        width: Math.max(minWidth, Math.round(vvW) - inset * 2),
        height: Math.max(minHeight, Math.round(vvH) - inset * 2),
    };
}

/** @param {Array<any>} sections @param {any} id */
export function normalizeAtelierSection(sections, id) {
    const wanted = String(id ?? '');
    if (sections.some((s) => s.id === wanted)) {
        return wanted;
    }
    return sections[0]?.id ?? '';
}

/** @param {number} n */
function safeNumber(n) {
    return Number.isFinite(Number(n)) ? Number(n) : null;
}

/** @param {any} value */
function escHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * @param {{
 *   host: HTMLElement,
 *   sections: Array<{id:string,label:string,icon:string,eyebrow?:string,title?:string,render:(host:HTMLElement)=>any,eager?:boolean}>,
 *   state?: () => Record<string, any>,
 *   setState?: (patch: Record<string, any>) => void,
 *   makeDraggable?: (win: HTMLElement, handle: HTMLElement,
 *                    opts: {ignoreSelector?:string,isEnabled?:()=>boolean,onStart?:()=>void,onEnd?:(pos:{left:number,top:number})=>void}) => any,
 *   anchorSelector?: string,
 *   title?: string,
 *   onOpen?: () => void,
 *   onClose?: () => void,
 *   onSectionChange?: (id: string) => void,
 *   onLayoutChange?: (layout: string) => void,
 *   onSkinChange?: (skin: string) => void,
 * }} options
 */
export function createAtelier(options) {
    const {
        host,
        sections,
        state = () => ({}),
        setState = () => {},
        makeDraggable,
        anchorSelector = '#sheld',
        title = 'SillyAtelier',
        onOpen,
        onClose,
        onSectionChange,
        onLayoutChange,
        onSkinChange,
    } = options;

    if (!host) {
        throw new Error('createAtelier: a host element is required');
    }
    if (!Array.isArray(sections) || !sections.length) {
        throw new Error('createAtelier: at least one section is required');
    }
    const seen = new Set();
    for (const section of sections) {
        if (!section || typeof section.id !== 'string' || !section.id
            || typeof section.label !== 'string' || typeof section.render !== 'function'
            || typeof section.icon !== 'string') {
            throw new Error('createAtelier: every section needs {id, label, icon, render(host)}');
        }
        if (seen.has(section.id)) {
            throw new Error(`createAtelier: duplicate section id "${section.id}"`);
        }
        seen.add(section.id);
    }

    // ----------------------------- chrome -----------------------------

    const navHtml = sections.map((section, index) => `
        <button type="button" class="k2a-navitem" data-k2a-nav="${section.id}" aria-current="false">
            <span class="k2a-navitem-icon">${glyph(section.icon)}</span>
            <span class="k2a-navitem-copy">
                <span class="k2a-navitem-label">${section.label}</span>
                <span class="k2a-navitem-index">${String(index + 1).padStart(2, '0')}</span>
            </span>
        </button>`).join('');

    const sectionHtml = sections.map((section) => `
        <div class="k2a-section" data-k2a-host="${section.id}" hidden></div>`).join('');

    const root = document.createElement('div');
    root.id = 'krea2_atelier';
    root.className = 'k2a-overlay';
    root.dataset.mode = 'unified';
    root.dataset.open = 'false';
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = `
        <div class="k2a-scrim" data-k2a-scrim></div>
        <section class="k2a-frame" id="krea2_atelier_frame" role="dialog" aria-modal="true" aria-label="${title}">
            <div class="k2a-grain" aria-hidden="true"></div>
            <aside class="k2a-rail">
                <div class="k2a-brand">
                    <span class="k2a-seal" aria-hidden="true">SA</span>
                    <span class="k2a-brandcopy">
                        <span class="k2a-brand-rule">Silly</span>
                        <span class="k2a-brand-name">Atelier</span>
                    </span>
                </div>
                <nav class="k2a-nav" aria-label="Atelier sections">${navHtml}</nav>
            </aside>
            <div class="k2a-main">
                <header class="k2a-top" data-k2a-drag>
                    <div class="k2a-top-title">
                        <span class="k2a-eyebrow" data-k2a-eyebrow>Atelier</span>
                        <h1 class="k2a-heading" data-k2a-heading>Compose</h1>
                    </div>
                    <div class="k2a-top-tools">
                        <span class="k2a-char" data-k2a-char hidden>
                            <img class="k2a-char-avatar" alt="" />
                            <span class="k2a-char-name"></span>
                        </span>
                        <span class="k2a-health" data-k2a-health data-health="unknown" title="ComfyUI">
                            <i class="k2a-health-dot" aria-hidden="true"></i>
                            <span class="k2a-health-text">ComfyUI</span>
                        </span>
                        <button type="button" class="k2a-iconbtn k2a-skinbtn" data-k2a-skin-toggle
                                title="Switch skin" aria-label="Switch skin">${glyph('flow')}</button>
                        <button type="button" class="k2a-iconbtn k2a-sidebtn" data-k2a-side-toggle hidden
                                title="Throw the window to the other side">${glyph('dock-left')}</button>
                        <button type="button" class="k2a-iconbtn k2a-dockbtn" data-k2a-dock hidden
                                title="Dock the panel beside the chat">${glyph('dock-right')}</button>
                        <button type="button" class="k2a-iconbtn" data-k2a-layout
                                title="Dock beside the chat">${glyph('dock-right')}</button>
                        <button type="button" class="k2a-iconbtn k2a-close" data-k2a-close
                                title="Close (Esc)" aria-label="Close">${glyph('x')}</button>
                    </div>
                </header>
                <div class="k2a-stage" data-k2a-stage>
                    ${sectionHtml}
                </div>
            </div>
            <div class="k2a-resize" data-k2a-resize aria-hidden="true" title="Drag to resize"></div>
        </section>`;
    host.appendChild(root);

    const frame = /** @type {HTMLElement} */ (root.querySelector('.k2a-frame'));
    const topbar = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-drag]'));
    const stage = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-stage]'));
    const scrim = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-scrim]'));
    const eyebrowEl = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-eyebrow]'));
    const headingEl = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-heading]'));
    const charChip = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-char]'));
    const charAvatar = /** @type {HTMLImageElement} */ (root.querySelector('.k2a-char-avatar'));
    const charName = /** @type {HTMLElement} */ (root.querySelector('.k2a-char-name'));
    const healthEl = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-health]'));
    const healthText = /** @type {HTMLElement} */ (root.querySelector('.k2a-health-text'));
    const skinBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-k2a-skin-toggle]'));
    const sideBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-k2a-side-toggle]'));
    const layoutBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-k2a-layout]'));
    const dockBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-k2a-dock]'));
    const closeBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-k2a-close]'));
    const resizeGrip = /** @type {HTMLElement} */ (root.querySelector('[data-k2a-resize]'));

    const navButtons = new Map(
        [...root.querySelectorAll('[data-k2a-nav]')].map((el) => [
            /** @type {HTMLElement} */ (el).dataset.k2aNav,
            /** @type {HTMLElement} */ (el),
        ]),
    );
    const hosts = new Map(
        [...root.querySelectorAll('[data-k2a-host]')].map((el) => [
            /** @type {HTMLElement} */ (el).dataset.k2aHost,
            /** @type {HTMLElement} */ (el),
        ]),
    );

    let current = normalizeAtelierSection(sections, state().atelier_section);
    let layout = normalizeAtelierLayout(state().atelier_layout);
    let skin = normalizeAtelierSkin(state().atelier_skin);
    let side = normalizeAtelierSide(state().atelier_side);
    let isOpen = false;
    let lastFocus = null;
    /** Elements we put `inert` on while the unified modal is open. */
    /** @type {Set<HTMLElement>} */
    const inertEls = new Set();

    /** Visible, focusable controls inside the folio, in DOM order. */
    function focusableItems() {
        const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        return [...frame.querySelectorAll(selector)]
            .filter((el) => el instanceof HTMLElement
                && el.getClientRects().length > 0
                && !el.hasAttribute('hidden')
                && el.getAttribute('aria-hidden') !== 'true');
    }

    /** A SillyTavern dialog/popup is in front of the Atelier. */
    function stPopupOpen() {
        return Boolean(document.querySelector('dialog[open], .popup[open]'));
    }

    /**
     * Unified layout is a modal: background chat is inert, page scroll locked,
     * aria-modal true. Side layout is non-modal (the chat stays usable).
     */
    function updateModalState() {
        const modal = isOpen && layout === 'unified';
        frame.setAttribute('aria-modal', modal ? 'true' : 'false');
        root.dataset.modal = modal ? 'true' : 'false';
        if (modal) {
            const anchor = document.querySelector(anchorSelector);
            if (anchor instanceof HTMLElement && !anchor.hasAttribute('inert')) {
                anchor.setAttribute('inert', '');
                inertEls.add(anchor);
            }
            document.documentElement.classList.add('k2a-scroll-lock');
            document.body?.classList.add('k2a-scroll-lock');
        }
        else {
            for (const el of inertEls) {
                el.removeAttribute('inert');
            }
            inertEls.clear();
            document.documentElement.classList.remove('k2a-scroll-lock');
            document.body?.classList.remove('k2a-scroll-lock');
        }
    }

    /** @type {Map<string, {host:HTMLElement, handle:any}>} */
    const renders = new Map();

    // ----------------------------- sections -----------------------------

    function sectionById(id) {
        return sections.find((s) => s.id === id) ?? sections[0];
    }

    function renderSection(section, { force = false } = {}) {
        const hostEl = hosts.get(section.id);
        if (!hostEl) {
            return;
        }
        const existing = renders.get(section.id);
        if (existing && !force && existing.host === hostEl && hostEl.childNodes.length) {
            return;
        }
        if (existing) {
            // Let the old section release listeners/subscriptions before its DOM goes.
            try {
                existing.handle?.close?.();
            }
            catch (error) {
                console.warn(`[SillyAtelier] section "${section.id}" close failed`, error);
            }
        }
        hostEl.innerHTML = '';
        try {
            const handle = section.render(hostEl) || null;
            renders.set(section.id, { host: hostEl, handle });
        }
        catch (error) {
            console.error(`[SillyAtelier] section "${section.id}" failed to render`, error);
            renders.set(section.id, { host: hostEl, handle: null });
            hostEl.innerHTML = '<div class="k2a-empty k2a-rise"><b>This section could not be drawn.</b>'
                + `<span>${escHtml(String(/** @type {any} */ (error)?.message ?? error))}</span></div>`;
        }
    }

    function activate(id) {
        const next = normalizeAtelierSection(sections, id);
        const section = sectionById(next);
        current = section.id;

        for (const [sectionId, button] of navButtons) {
            const on = sectionId === section.id;
            button.classList.toggle('is-active', on);
            button.setAttribute('aria-current', on ? 'page' : 'false');
        }
        for (const [sectionId, hostEl] of hosts) {
            hostEl.hidden = sectionId !== section.id;
        }
        const entry = renders.get(section.id);
        if (!entry || entry.host !== hosts.get(section.id) || !hosts.get(section.id)?.childNodes.length) {
            renderSection(section);
        }
        else {
            try {
                entry.handle?.refresh?.();
            }
            catch (error) {
                console.warn(`[SillyAtelier] section refresh failed for ${section.id}`, error);
            }
        }

        eyebrowEl.textContent = section.eyebrow || 'Atelier';
        headingEl.textContent = section.title || section.label;

        stage.classList.remove('k2a-stage-enter');
        void stage.offsetWidth;
        stage.classList.add('k2a-stage-enter');

        setState({ atelier_section: section.id });
        onSectionChange?.(section.id);
    }

    // ----------------------------- layout -----------------------------

    function isNarrow() {
        return window.innerWidth <= 1000;
    }

    function anchorRect() {
        const anchor = document.querySelector(anchorSelector);
        if (!(anchor instanceof HTMLElement)) {
            return null;
        }
        const r = anchor.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) {
            return null;
        }
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    }

    function updateChrome() {
        const sideLayout = layout === 'side';
        const sideNow = normalizeAtelierSide(state().atelier_side);
        frame.classList.toggle('is-side', sideLayout);
        frame.classList.toggle('is-compact', sideLayout || isNarrow());
        root.dataset.mode = layout;
        root.dataset.skin = skin;
        root.dataset.side = sideNow;
        if (document.body) {
            document.body.dataset.k2aSkin = skin;
        }
        // The top-bar button previews the NEXT skin in the cycle.
        const nextSkin = ATELIER_SKINS[(ATELIER_SKINS.indexOf(skin) + 1) % ATELIER_SKINS.length];
        const skinNames = { editorial: 'Editorial', flow: 'Flow', adaptive: 'Adaptive (from theme)' };
        const skinIcons = { editorial: 'flow', flow: 'dials', adaptive: 'paper' };
        skinBtn.innerHTML = glyph(skinIcons[skin] || 'flow');
        const skinLabel = `Switch skin: ${skinNames[nextSkin] || nextSkin}`;
        skinBtn.title = skinLabel;
        skinBtn.setAttribute('aria-label', skinLabel);
        frame.setAttribute('aria-modal', sideLayout ? 'false' : 'true');
        layoutBtn.innerHTML = sideLayout ? glyph('unified') : glyph('dock-right');
        layoutBtn.title = sideLayout ? 'Open as the unified window' : 'Dock beside the chat';
        layoutBtn.setAttribute('aria-label', layoutBtn.title);
        sideBtn.hidden = !sideLayout;
        const otherSide = sideNow === 'right' ? 'left' : 'right';
        sideBtn.innerHTML = glyph(otherSide === 'left' ? 'dock-left' : 'dock-right');
        sideBtn.title = `Throw the window to the ${otherSide} side`;
        sideBtn.setAttribute('aria-label', sideBtn.title);
        const floated = state().atelier_floated === true;
        dockBtn.hidden = !sideLayout || !floated;
        closeBtn.title = 'Close';
    }

    function clearInlineRect() {
        frame.style.left = '';
        frame.style.top = '';
        frame.style.width = '';
        frame.style.height = '';
        delete frame.dataset.floated;
        delete frame.dataset.vpAnchor;
        root.style.left = '';
        root.style.top = '';
        root.style.width = '';
        root.style.height = '';
    }

    function applyRect(rect) {
        if (!rect) {
            return;
        }
        frame.style.left = `${Math.round(rect.left)}px`;
        frame.style.top = `${Math.round(rect.top)}px`;
        frame.style.width = `${Math.round(rect.width)}px`;
        frame.style.height = `${Math.round(rect.height)}px`;
    }

    /** Preferred panel size the user dragged out with the resize grip. */
    function savedSize() {
        const size = state().atelier_size;
        if (!size || typeof size !== 'object') {
            return { width: null, height: null };
        }
        const width = safeNumber(size.width);
        const height = safeNumber(size.height);
        return {
            width: width && width > 0 ? width : null,
            height: height && height > 0 ? height : null,
        };
    }

    function applySidePlacement() {
        delete frame.dataset.vpAnchor;
        if (layout !== 'side') {
            clearInlineRect();
            return;
        }
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const saved = state().atelier_pos;
        const floated = state().atelier_floated === true;
        const sideNow = normalizeAtelierSide(state().atelier_side);
        const size = savedSize();
        const prefW = size.width ?? 420;
        const prefH = size.height;
        if (floated && saved && safeNumber(saved.left) !== null && safeNumber(saved.top) !== null) {
            const width = Math.max(280, Math.min(safeNumber(saved.width) ?? prefW, vw - 16));
            const height = Math.max(300, Math.min(safeNumber(saved.height) ?? prefH ?? Math.round(vh * 0.78), vh - 16));
            const left = Math.min(Math.max(0, Math.round(safeNumber(saved.left) ?? 0)), Math.max(0, vw - 80));
            const top = Math.min(Math.max(0, Math.round(safeNumber(saved.top) ?? 0)), Math.max(0, vh - 60));
            applyRect({ left, top, width, height });
            frame.dataset.floated = 'true';
        }
        else {
            const dock = isNarrow()
                ? fallbackSideRect({ viewportWidth: vw, viewportHeight: vh, width: prefW, height: prefH, side: sideNow })
                : (computeDockRect({
                    anchor: anchorRect(),
                    viewportWidth: vw,
                    viewportHeight: vh,
                    width: prefW,
                    height: prefH,
                    side: sideNow,
                }) ?? fallbackSideRect({ viewportWidth: vw, viewportHeight: vh, width: prefW, height: prefH, side: sideNow }));
            applyRect(dock);
            delete frame.dataset.floated;
        }
        dockBtn.hidden = !(state().atelier_floated === true);
    }

    /**
     * Anchor the unified shell to the visual viewport when the camera has
     * drifted away from the layout viewport (phone keyboard, pan). When the
     * two agree, the CSS vw/dvh centring is already correct and the inline
     * rect is removed so the stylesheet stays in charge. Side mode owns its
     * own inline rect and is untouched here.
     */
    function applyUnifiedPlacement() {
        if (layout !== 'unified') {
            delete frame.dataset.vpAnchor;
            root.style.left = '';
            root.style.top = '';
            root.style.width = '';
            root.style.height = '';
            return;
        }
        const rect = isOpen && isNarrow()
            ? computeUnifiedCameraRect({
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                visualViewport: window.visualViewport ?? null,
            })
            : null;
        if (!rect) {
            delete frame.dataset.vpAnchor;
            frame.style.left = '';
            frame.style.top = '';
            frame.style.width = '';
            frame.style.height = '';
            root.style.left = '';
            root.style.top = '';
            root.style.width = '';
            root.style.height = '';
            return;
        }
        applyRect(rect);
        frame.dataset.vpAnchor = '1';
        // The scrim and the click surface must follow the camera as well.
        root.style.left = `${rect.left}px`;
        root.style.top = `${rect.top}px`;
        root.style.width = `${rect.width}px`;
        root.style.height = `${rect.height}px`;
    }

    function placeFrame() {
        if (layout === 'side') {
            applySidePlacement();
        }
        else {
            applyUnifiedPlacement();
        }
    }

    function setLayout(next, { resetFloat = false } = {}) {
        const mode = normalizeAtelierLayout(next);
        layout = mode;
        if (resetFloat) {
            setState({ atelier_floated: false, atelier_pos: null });
        }
        updateChrome();
        placeFrame();
        updateModalState();
        setState({ atelier_layout: mode });
        onLayoutChange?.(mode);
    }

    function floatPanel() {
        if (layout !== 'side') {
            return;
        }
        const already = state().atelier_floated === true;
        const r = frame.getBoundingClientRect();
        const pos = {
            left: Math.round(r.left),
            top: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
        };
        applyRect(pos);
        frame.dataset.floated = 'true';
        if (!already) {
            setState({ atelier_floated: true, atelier_pos: pos, atelier_size: { width: pos.width, height: pos.height } });
        }
        dockBtn.hidden = false;
    }

    function redock() {
        setState({ atelier_floated: false, atelier_pos: null });
        updateChrome();
        applySidePlacement();
    }

    /** Throw the panel to the left or right margin. */
    function setSide(next, { dock = true } = {}) {
        const value = normalizeAtelierSide(next);
        side = value;
        if (dock) {
            setState({ atelier_side: value, atelier_floated: false, atelier_pos: null });
        }
        else {
            setState({ atelier_side: value });
        }
        updateChrome();
        applySidePlacement();
    }

    /** The ST-hosted blocks (SD settings launcher, Character LoRA editor) sit
     *  outside the Atelier shell, so the adaptive palette is written to them
     *  through a style element that also reaches elements created later.
     *  @param {Record<string,string>|null} palette */
    function applyHostPalette(palette) {
        let el = document.getElementById('krea2-adaptive-host');
        if (!palette) {
            if (el) el.textContent = '';
            return;
        }
        if (!el) {
            el = document.createElement('style');
            el.id = 'krea2-adaptive-host';
            document.head.appendChild(el);
        }
        const decls = Object.entries(palette).map(([name, value]) => `${name}: ${value};`).join(' ');
        el.textContent = `.k2a-sd-card, #charlora-block, #charlora-settings { ${decls} }`;
    }

    /** Push the adaptive palette onto the shell; clear it for the fixed skins. */
    function applySkinVars() {
        if (skin === 'adaptive') {
            const palette = deriveAdaptivePalette(readStThemeVars());
            for (const [name, value] of Object.entries(palette)) {
                root.style.setProperty(name, value);
            }
            applyHostPalette(palette);
        }
        else {
            for (const name of ADAPTIVE_VAR_NAMES) {
                root.style.removeProperty(name);
            }
            applyHostPalette(null);
        }
    }

    // The adaptive skin follows the user's theme live: ST writes the
    // --SmartTheme* variables inline on <html>, so attribute mutations are the
    // signal that a theme or a colour picker changed.
    let themeObserver = null;
    let themeRefreshTimer = 0;
    function scheduleAdaptiveRefresh() {
        if (skin !== 'adaptive' || themeRefreshTimer) {
            return;
        }
        themeRefreshTimer = setTimeout(() => {
            themeRefreshTimer = 0;
            if (skin === 'adaptive') {
                applySkinVars();
            }
        }, 60);
    }
    function bindThemeObserver() {
        if (themeObserver || typeof MutationObserver !== 'function') {
            return;
        }
        themeObserver = new MutationObserver(scheduleAdaptiveRefresh);
        const opts = { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] };
        themeObserver.observe(document.documentElement, opts);
        if (document.body) {
            themeObserver.observe(document.body, opts);
        }
    }

    /** Swap the visual skin without rebuilding a single section. */
    function setSkin(next, { persist = true } = {}) {
        const value = normalizeAtelierSkin(next);
        skin = value;
        applySkinVars();
        updateChrome();
        if (persist) {
            setState({ atelier_skin: value });
        }
        onSkinChange?.(value);
    }

    function toggleSkin() {
        const index = ATELIER_SKINS.indexOf(skin);
        setSkin(ATELIER_SKINS[(index + 1) % ATELIER_SKINS.length]);
    }

    // Keep the docked panel glued to the chat margin.
    let observedAnchor = null;
    let observer = null;
    function bindAnchorObserver() {
        if (typeof ResizeObserver !== 'function') {
            return;
        }
        const anchor = document.querySelector(anchorSelector);
        if (!(anchor instanceof HTMLElement) || anchor === observedAnchor) {
            return;
        }
        if (observedAnchor && observer) {
            try {
                observer.unobserve(observedAnchor);
            }
            catch {
                // element gone
            }
        }
        observedAnchor = anchor;
        observer = observer || new ResizeObserver(() => {
            if (isOpen && layout === 'side' && state().atelier_floated !== true) {
                applySidePlacement();
            }
        });
        observer.observe(anchor);
    }

    const onResize = () => {
        frame.classList.toggle('is-compact', layout === 'side' || isNarrow());
        if (!isOpen) {
            return;
        }
        if (layout === 'side') {
            bindAnchorObserver();
            applySidePlacement();
        }
        else {
            applyUnifiedPlacement();
        }
    };
    window.addEventListener('resize', onResize);

    // The visual viewport can drift away from the layout viewport on phones
    // (keyboard, pan). Keep the unified shell glued to the camera while it
    // is open; the CSS vw/dvh centring covers every case where the two agree.
    // Debounce with a timer, not requestAnimationFrame: rAF is paused in
    // hidden tabs, and the shell would stop tracking the camera exactly when
    // the user is elsewhere on the page.
    /** @type {any} */
    let vvTimer = 0;
    const onVisualViewportChange = () => {
        if (vvTimer) {
            return;
        }
        vvTimer = setTimeout(() => {
            vvTimer = 0;
            if (isOpen && layout === 'unified') {
                applyUnifiedPlacement();
            }
        }, 80);
    };
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', onVisualViewportChange);
        window.visualViewport.addEventListener('scroll', onVisualViewportChange);
    }

    // ----------------------------- open / close -----------------------------

    function open(sectionId) {
        if (sectionId) {
            activate(sectionId);
        }
        else if (!renders.has(current)) {
            activate(current);
        }
        if (!isOpen) {
            lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            bindAnchorObserver();
            root.dataset.open = 'true';
            root.classList.add('is-open');
            root.setAttribute('aria-hidden', 'false');
            isOpen = true;
            applySkinVars();
            updateChrome();
            placeFrame();
            updateModalState();
            onOpen?.();
            // Let the entrance animation start before moving focus.
            requestAnimationFrame(() => {
                const target = root.querySelector('.k2a-section:not([hidden]) [data-k2a-autofocus]')
                    || root.querySelector('.k2a-section:not([hidden]) input, .k2a-section:not([hidden]) select, .k2a-section:not([hidden]) textarea, .k2a-section:not([hidden]) button');
                if (target instanceof HTMLElement) {
                    try {
                        target.focus({ preventScroll: true });
                    }
                    catch {
                        // focus is a nicety
                    }
                }
            });
        }
        else {
            updateChrome();
        }
    }

    function close() {
        if (!isOpen) {
            return;
        }
        isOpen = false;
        root.dataset.open = 'false';
        root.classList.remove('is-open');
        root.setAttribute('aria-hidden', 'true');
        updateModalState();
        try {
            lastFocus?.focus?.({ preventScroll: true });
        }
        catch {
            // focused element may be gone
        }
        onClose?.();
    }

    // ----------------------------- events -----------------------------

    for (const [id, button] of navButtons) {
        button.addEventListener('click', () => activate(id));
    }

    scrim.addEventListener('click', () => {
        if (layout === 'unified') {
            close();
        }
    });
    closeBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
    });
    layoutBtn.addEventListener('click', () => {
        if (layout === 'unified') {
            setLayout('side', { resetFloat: false });
            // A fresh dock click should snap back to the margin, even if a
            // stale floated position was persisted.
            if (state().atelier_floated === true) {
                redock();
            }
        }
        else {
            setLayout('unified');
        }
    });
    skinBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleSkin();
    });
    dockBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        redock();
    });
    sideBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const currentSide = normalizeAtelierSide(state().atelier_side);
        setSide(currentSide === 'right' ? 'left' : 'right');
    });

    // Double-clicking the header in side mode throws the panel to the other
    // margin as well — the quick gesture for "move it left".
    topbar.addEventListener('dblclick', (event) => {
        if (layout !== 'side') {
            return;
        }
        if (event.target instanceof Element && event.target.closest('button, input, select, textarea, a')) {
            return;
        }
        const currentSide = normalizeAtelierSide(state().atelier_side);
        setSide(currentSide === 'right' ? 'left' : 'right');
    });

    // ---- resize grip: free resize in side mode, persisted in atelier_size ----
    /** @type {{pointerId:number, startX:number, startY:number, rect:{left:number, top:number, width:number, height:number}}|null} */
    let resizing = null;
    resizeGrip.addEventListener('pointerdown', (event) => {
        if (layout !== 'side' || event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        // Resizing a docked panel turns it into a free window first, so the
        // width is not clamped by the chat margin while the user drags.
        if (state().atelier_floated !== true) {
            floatPanel();
        }
        const r = frame.getBoundingClientRect();
        resizing = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        };
        frame.dataset.resizing = '1';
        try {
            resizeGrip.setPointerCapture(event.pointerId);
        }
        catch {
            // capture is a nicety
        }
    });
    const onResizeMove = (event) => {
        if (!resizing || event.pointerId !== resizing.pointerId) {
            return;
        }
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const left = Math.round(resizing.rect.left);
        const top = Math.round(resizing.rect.top);
        const maxW = Math.max(300, vw - left - 8);
        const maxH = Math.max(300, vh - top - 8);
        const width = Math.min(maxW, Math.max(300, Math.round(resizing.rect.width + (event.clientX - resizing.startX))));
        const height = Math.min(maxH, Math.max(300, Math.round(resizing.rect.height + (event.clientY - resizing.startY))));
        applyRect({ left, top, width, height });
        event.preventDefault();
    };
    const endResize = (event) => {
        if (!resizing || event.pointerId !== resizing.pointerId) {
            return;
        }
        resizing = null;
        delete frame.dataset.resizing;
        try {
            resizeGrip.releasePointerCapture(event.pointerId);
        }
        catch {
            // already released
        }
        const r = frame.getBoundingClientRect();
        const pos = { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        setState({ atelier_floated: true, atelier_pos: pos, atelier_size: { width: pos.width, height: pos.height } });
        dockBtn.hidden = false;
    };
    resizeGrip.addEventListener('pointermove', onResizeMove);
    resizeGrip.addEventListener('pointerup', endResize);
    resizeGrip.addEventListener('pointercancel', endResize);

    document.addEventListener('keydown', (event) => {
        if (!isOpen) {
            return;
        }
        if (event.key === 'Escape') {
            // A SillyTavern popup in front owns Escape; never close the Atelier
            // underneath it, and respect a handler that already consumed it.
            if (event.defaultPrevented || stPopupOpen()) {
                return;
            }
            event.preventDefault();
            close();
            return;
        }
        if (event.key === 'Tab' && layout === 'unified' && root.dataset.modal === 'true' && !stPopupOpen()) {
            const items = focusableItems();
            if (!items.length) {
                event.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            if (!(active instanceof Node) || !frame.contains(active)) {
                event.preventDefault();
                first.focus();
            }
            else if (event.shiftKey && (active === first || active === frame)) {
                event.preventDefault();
                last.focus();
            }
            else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        }
    });

    // Keep keyboard focus inside the modal while it is open; ST popups above
    // it keep their own focus management.
    document.addEventListener('focusin', (event) => {
        if (!isOpen || layout !== 'unified' || root.dataset.modal !== 'true' || stPopupOpen()) {
            return;
        }
        const target = event.target;
        if (target instanceof Node && frame.contains(target)) {
            return;
        }
        const items = focusableItems();
        items[0]?.focus?.({ preventScroll: true });
    });

    if (typeof makeDraggable === 'function') {
        makeDraggable(frame, topbar, {
            ignoreSelector: 'button, input, select, textarea, a, .k2a-health',
            isEnabled: () => layout === 'side' && !isNarrow(),
            onStart: floatPanel,
            onEnd: (pos) => {
                if (layout !== 'side') {
                    return;
                }
                const r = frame.getBoundingClientRect();
                const next = {
                    left: Math.round(pos.left ?? r.left),
                    top: Math.round(pos.top ?? r.top),
                    width: Math.round(r.width || 420),
                    height: Math.round(r.height || 600),
                };
                // Thrown against an edge? Dock there instead of parking it half
                // off-screen.
                const snap = detectEdgeSnap({
                    ...next,
                    viewportWidth: window.innerWidth,
                    viewportHeight: window.innerHeight,
                });
                const size = { width: next.width, height: next.height };
                if (snap) {
                    side = snap;
                    setState({ atelier_side: snap, atelier_floated: false, atelier_pos: null, atelier_size: size });
                    updateChrome();
                    applySidePlacement();
                    return;
                }
                setState({ atelier_floated: true, atelier_pos: next, atelier_size: size });
                dockBtn.hidden = false;
            },
        });
    }

    // ----------------------------- public API -----------------------------

    function setIdentity({ name = '', avatar = '' } = {}) {
        const label = String(name || '').trim();
        const file = String(avatar || '').trim();
        charChip.hidden = !label && !file;
        charName.textContent = label || 'Current chat';
        if (file) {
            charAvatar.src = file.startsWith('/') || /^https?:/.test(file) ? file : `/characters/${encodeURIComponent(file)}`;
            charAvatar.style.display = '';
        }
        else {
            charAvatar.removeAttribute('src');
            charAvatar.style.display = 'none';
        }
    }

    function setHealth(next) {
        const status = typeof next === 'string' ? next : String(next?.status ?? 'unknown');
        const label = typeof next === 'object' && next
            ? String(next.label || next.text || '')
            : '';
        healthEl.dataset.health = status;
        if (status === 'up') {
            healthText.textContent = label || 'ComfyUI online';
        }
        else if (status === 'down') {
            healthText.textContent = label || 'ComfyUI offline';
        }
        else {
            healthText.textContent = label || 'ComfyUI unchecked';
        }
        healthEl.title = typeof next === 'object' && next?.title ? String(next.title) : healthText.textContent;
    }

    // Initial chrome + eager sections.
    applySkinVars();
    bindThemeObserver();
    updateChrome();
    placeFrame();
    updateModalState();
    for (const section of sections) {
        if (section.eager) {
            renderSection(section);
        }
    }
    if (renders.has(current)) {
        const section = sectionById(current);
        eyebrowEl.textContent = section.eyebrow || 'Atelier';
        headingEl.textContent = section.title || section.label;
    }

    // Eager settings hosts exist before the window ever opens, so the rest of
    // the extension can find its control ids and wire them at boot.
    return {
        element: root,
        frame,
        open,
        close,
        isOpen: () => isOpen,
        activate,
        getSection: () => current,
        getLayout: () => layout,
        setLayout,
        getSkin: () => skin,
        setSkin,
        toggleSkin,
        getSide: () => normalizeAtelierSide(state().atelier_side),
        setSide,
        redock,
        refreshSection: (id) => {
            const section = sectionById(id);
            renderSection(section, { force: true });
            if (id === current) {
                try {
                    renders.get(id)?.handle?.refresh?.();
                }
                catch {
                    // refresh is best-effort
                }
            }
        },
        setIdentity,
        setHealth,
    };
}
