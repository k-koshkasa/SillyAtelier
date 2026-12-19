/**
 * glyphs.js — the Atelier's own line-drawn icon set.
 *
 * Every icon is a 24×24 inline SVG drawn with a 1.4px round-capped stroke:
 * thin, editorial, no icon font. The shell, the panels and the character
 * block all render through glyph(name); nothing in the Atelier UI hard-codes
 * a Font Awesome glyph. Pure module — no SillyTavern imports.
 */

/** @type {Record<string, string>} */
export const GLYPHS = {
    // ---- navigation ----------------------------------------------------
    quill: '<path d="M20 4c-6.4.2-11.3 3-13.9 7.4-1.6 2.6-2 5-2 8.6 3.6 0 6-.4 8.5-2C17 15.5 19.8 10.5 20 4Z"/><path d="M4.6 19.4 15 9"/>',
    books: '<path d="M4 5.5h4.8v14H4zM9.6 4h4.6v15.5H9.6z"/><path d="m15.4 5.7 3.8 1-2.6 12.8-3.8-1z"/>',
    frames: '<rect x="3" y="4.5" width="18" height="15" rx="2.4"/><circle cx="8.2" cy="9.4" r="1.6"/><path d="M4.3 17.2 9 12.6l3.2 3.1 2.7-2.6 4.8 4.1"/>',
    braces: '<path d="M8.5 4C6.6 4 6.4 5.4 6.4 6.8v2.4c0 1.4-.8 2.3-2.4 2.8 1.6.5 2.4 1.4 2.4 2.8v2.4c0 1.4.2 2.8 2.1 2.8"/><path d="M15.5 4c1.9 0 2.1 1.4 2.1 2.8v2.4c0 1.4.8 2.3 2.4 2.8-1.6.5-2.4 1.4-2.4 2.8v2.4c0 1.4-.2 2.8-2.1 2.8"/>',
    dials: '<path d="M4 7h7M15 7h5M4 17h4M12 17h8"/><circle cx="13" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',

    // ---- chrome --------------------------------------------------------
    x: '<path d="m6.2 6.2 11.6 11.6M17.8 6.2 6.2 17.8"/>',
    grip: '<circle cx="9" cy="6.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="6.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="9" cy="17.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="17.6" r="1.1" fill="currentColor" stroke="none"/>',
    'dock-right': '<rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M14.6 4.5v15M17.2 9.4l2 2.6-2 2.6"/>',
    'dock-left': '<rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M9.4 4.5v15M6.8 9.4l-2 2.6 2 2.6"/>',
    unified: '<rect x="3" y="5" width="18" height="14" rx="2.4"/><rect x="7.2" y="8.6" width="9.6" height="6.8" rx="1.4"/>',
    'arrow-ne': '<path d="M7.2 16.8 16.8 7.2M9.4 7.2h7.4v7.4"/>',
    'arrow-right': '<path d="M4.5 12h15M13.4 6l6 6-6 6"/>',
    'chevron-right': '<path d="m9.4 5.6 6.6 6.4-6.6 6.4"/>',
    'chevron-down': '<path d="m5.6 9.4 6.4 6.6 6.4-6.6"/>',
    plus: '<path d="M12 4.8v14.4M4.8 12h14.4"/>',
    check: '<path d="m4.8 12.6 4.9 4.9L19.4 6.8"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.6"/><path d="m20.4 20.4-4.8-4.8"/>',
    refresh: '<path d="M20.2 12a8.2 8.2 0 1 1-2.5-6"/><path d="M20.2 3.8v5h-5"/>',
    scan: '<path d="M4.5 9V5.8a1.3 1.3 0 0 1 1.3-1.3H9M15 4.5h3.2a1.3 1.3 0 0 1 1.3 1.3V9M19.5 15v3.2a1.3 1.3 0 0 1-1.3 1.3H15M9 19.5H5.8a1.3 1.3 0 0 1-1.3-1.3V15"/><circle cx="12" cy="12" r="3.2"/>',

    // ---- card actions --------------------------------------------------
    pin: '<path d="M9.2 3.6h5.6l-.9 6.2 2.8 3.4H7.3l2.8-3.4z"/><path d="M12 13.2v7.2"/>',
    frost: '<path d="M12 3.2v17.6M4.3 7.6l15.4 8.8M19.7 7.6 4.3 16.4"/><path d="m9.8 5-1.6-1.6M14.2 5l1.6-1.6M9.8 19l-1.6 1.6M14.2 19l1.6 1.6"/>',
    trash: '<path d="M4.4 7h15.2M9.2 7V4.6h5.6V7"/><path d="m6.6 7 1 13h8.8l1-13M10 10.8v5.8M14 10.8v5.8"/>',
    archive: '<rect x="3.4" y="5" width="17.2" height="4.2" rx="1.4"/><path d="M5 9.2v8.4a1.4 1.4 0 0 0 1.4 1.4h11.2a1.4 1.4 0 0 0 1.4-1.4V9.2M9.8 13h4.4"/>',
    lock: '<rect x="5" y="10.4" width="14" height="9.2" rx="2"/><path d="M8.2 10.4V7.8a3.8 3.8 0 0 1 7.6 0v2.6"/>',
    file: '<path d="M6.4 3.6h7.2l4.4 4.4v12.4H6.4z"/><path d="M13.4 3.8v4.4h4.4"/><path d="M9 12.6h5.6M9 16.2h5.6"/>',
    copy: '<rect x="8.4" y="8.4" width="11.2" height="11.2" rx="2"/><path d="M15.6 8.4V6.8a2 2 0 0 0-2-2H6.8a2 2 0 0 0-2 2v6.8a2 2 0 0 0 2 2h1.6"/>',
    idcard: '<rect x="3" y="5" width="18" height="14" rx="2.4"/><circle cx="9" cy="10.6" r="2"/><path d="M6 15.6c.7-1.4 1.8-2 3-2s2.3.6 3 2M14.8 9.8h3.6M14.8 13.2h3.6"/>',

    // ---- compose recipes ----------------------------------------------
    portrait: '<circle cx="12" cy="8.2" r="3.6"/><path d="M5 20c1.1-3.5 3.7-5.3 7-5.3s5.9 1.8 7 5.3"/>',
    user: '<circle cx="10" cy="8" r="3.6"/><path d="M3.4 20c1-3.2 3.5-4.9 6.6-4.9"/><path d="m15 18.2 2.1 2.1 3.4-4"/>',
    stage: '<path d="M3.6 18.4c2-4.8 4.9-7.2 8.4-7.2s6.4 2.4 8.4 7.2z"/><circle cx="12" cy="6.4" r="2.6"/>',
    quote: '<path d="M5 6.4h5.4v5.2c0 3.4-1.5 5.4-4.4 6.2M13.6 6.4H19v5.2c0 3.4-1.5 5.4-4.4 6.2"/>',
    flow: '<path d="M3.2 9c2.9-3.4 5.8-3.4 8.8 0s5.9 3.4 8.8 0"/><path d="M3.2 15c2.9-3.4 5.8-3.4 8.8 0s5.9 3.4 8.8 0"/>',
    paper: '<path d="M6.4 3.6h7.2l4.4 4.4v12.4H6.4z"/><path d="M13.4 3.8v4.4h4.4"/><path d="M9 12.4h6M9 16h4"/>',
    sparkle: '<path d="m12 3.4 1.9 4.9 4.9 1.9-4.9 1.9L12 17l-1.9-4.9-4.9-1.9 4.9-1.9z"/><path d="m18.6 15.2.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
    message: '<path d="M20.6 14.4a2.2 2.2 0 0 1-2.2 2.2H7.4l-4 4V5.8a2.2 2.2 0 0 1 2.2-2.2h13a2.2 2.2 0 0 1 2 2.2z"/><path d="M8 8.8h8M8 12.4h5.2"/>',
    face: '<circle cx="12" cy="12" r="8.4"/><circle cx="9.2" cy="10.2" r=".95" fill="currentColor" stroke="none"/><circle cx="14.8" cy="10.2" r=".95" fill="currentColor" stroke="none"/><path d="M9.1 14.6c.95.95 1.9 1.4 2.9 1.4s1.95-.45 2.9-1.4"/>',
    horizon: '<rect x="3" y="4.5" width="18" height="15" rx="2.4"/><path d="M3.6 15.2c2.2-2.6 4.4-3.9 6.6-3.9 1.8 0 3.4 1 4.8 2.9 1.2-1.2 2.4-1.9 3.6-2.1 1-.2 1.8.1 2.4.7"/><circle cx="8" cy="9" r="1.5"/>',
    eye: '<path d="M1.9 12S5.7 5.6 12 5.6 22.1 12 22.1 12 18.3 18.4 12 18.4 1.9 12 1.9 12Z"/><circle cx="12" cy="12" r="2.9"/>',
    keyboard: '<rect x="2.6" y="6" width="18.8" height="12" rx="2.2"/><path d="M6.2 9.6h.01M9.4 9.6h.01M12.6 9.6h.01M15.8 9.6h.01M6.2 13h.01M17.8 13h.01M9 15.4h6"/>',
};

/**
 * @param {string} name key of GLYPHS
 * @param {string} [extraClass]
 * @returns {string} inline SVG markup
 */
export function glyph(name, extraClass = '') {
    const body = GLYPHS[name];
    if (!body) {
        throw new Error(`glyphs.js: unknown glyph "${name}"`);
    }
    const cls = extraClass ? `k2a-glyph ${extraClass}` : 'k2a-glyph';
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" `
        + `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" `
        + `aria-hidden="true" focusable="false">${body}</svg>`;
}
