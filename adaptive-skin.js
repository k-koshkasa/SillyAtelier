/**
 * adaptive-skin.js — derive the Atelier palette from the active SillyTavern
 * theme.
 *
 * Pure math, no DOM: atelier.js reads the `--SmartTheme*` variables and hands
 * the raw strings in; this module turns them into the `--k2a-*` token layer so
 * the extension can look like it belongs to the user's theme without touching
 * fonts, spacing or layout. Every derived colour keeps a readable contrast
 * against the surface it sits on (text falls back to black/white, accents are
 * lightened/darkened until they read).
 */

/** @typedef {{r:number,g:number,b:number,a:number}} Rgba */

/** @param {number} n @param {number} [lo] @param {number} [hi] */
function clamp(n, lo = 0, hi = 255) {
    return Math.min(hi, Math.max(lo, n));
}

/** @param {number} n */
function byte(n) {
    return Math.round(clamp(n));
}

/**
 * Parse a CSS colour as computed by getComputedStyle: rgb()/rgba(), #hex or a
 * bare "r, g, b[, a]" triplet.
 * @param {any} input
 * @returns {Rgba|null}
 */
export function parseCssColor(input) {
    const text = String(input ?? '').trim();
    if (!text) {
        return null;
    }
    const fn = /^rgba?\(([^)]+)\)$/i.exec(text);
    if (fn) {
        const parts = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
            const a = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1;
            return { r: clamp(parts[0]), g: clamp(parts[1]), b: clamp(parts[2]), a: clamp(a, 0, 1) };
        }
    }
    const bare = /^([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?$/.exec(text);
    if (bare) {
        return {
            r: clamp(Number(bare[1])),
            g: clamp(Number(bare[2])),
            b: clamp(Number(bare[3])),
            a: bare[4] !== undefined ? clamp(Number(bare[4]), 0, 1) : 1,
        };
    }
    const hex = /^#([0-9a-f]{3,8})$/i.exec(text);
    if (hex) {
        const h = hex[1];
        const expand = (s) => s.length === 1 ? s + s : s;
        if (h.length === 3 || h.length === 4) {
            const [r, g, b, a] = h.split('').map((c) => parseInt(expand(c), 16));
            return { r, g, b, a: h.length === 4 ? a / 255 : 1 };
        }
        if (h.length === 6 || h.length === 8) {
            return {
                r: parseInt(h.slice(0, 2), 16),
                g: parseInt(h.slice(2, 4), 16),
                b: parseInt(h.slice(4, 6), 16),
                a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
            };
        }
    }
    return null;
}

/** @param {Rgba} c */
export function formatRgb(c) {
    return `rgb(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)})`;
}

/** @param {Rgba} c @param {number} [alpha] */
export function formatRgba(c, alpha = c.a) {
    return `rgba(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}, ${Number(clamp(alpha, 0, 1).toFixed(3))})`;
}

/** @param {Rgba} c @returns {string} "r, g, b" for rgb(var(--token)) usage */
export function rgbTriplet(c) {
    return `${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}`;
}

/** @param {Rgba} a @param {Rgba} b @param {number} t weight of b (0..1) @returns {Rgba} */
export function mix(a, b, t) {
    const k = clamp(t, 0, 1);
    return {
        r: a.r + (b.r - a.r) * k,
        g: a.g + (b.g - a.g) * k,
        b: a.b + (b.b - a.b) * k,
        a: a.a + (b.a - a.a) * k,
    };
}

/** Composite a translucent colour over an opaque base. @param {Rgba} fg @param {Rgba} bg */
export function composite(fg, bg) {
    const a = clamp(fg.a, 0, 1);
    return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1,
    };
}

/** @param {Rgba} c */
function channel(c) {
    const v = clamp(c, 0, 255) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance. @param {Rgba} c */
export function luminance(c) {
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG contrast ratio. @param {Rgba} a @param {Rgba} b */
export function contrast(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** @param {Rgba} c @returns {{h:number,s:number,l:number}} h 0..360, s/l 0..1 */
function rgbToHsl(c) {
    const r = clamp(c.r) / 255;
    const g = clamp(c.g) / 255;
    const b = clamp(c.b) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (!d) {
        return { h: 0, s: 0, l };
    }
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) {
        h = ((g - b) / d + (g < b ? 6 : 0));
    }
    else if (max === g) {
        h = (b - r) / d + 2;
    }
    else {
        h = (r - g) / d + 4;
    }
    return { h: h * 60, s, l };
}

/** @param {number} h @param {number} s @param {number} l @returns {Rgba} */
function hslToRgb(h, s, l) {
    const hh = ((h % 360) + 360) % 360 / 360;
    const ss = clamp(s, 0, 1);
    const ll = clamp(l, 0, 1);
    if (!ss) {
        const v = byte(ll * 255);
        return { r: v, g: v, b: v, a: 1 };
    }
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    const hue = (t) => {
        let tt = t;
        if (tt < 0) tt += 1;
        if (tt > 1) tt -= 1;
        if (tt < 1 / 6) return p + (q - p) * 6 * tt;
        if (tt < 1 / 2) return q;
        if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
    };
    return { r: hue(hh + 1 / 3) * 255, g: hue(hh) * 255, b: hue(hh - 1 / 3) * 255, a: 1 };
}

/**
 * Move a colour around the hue wheel while keeping it readable on `surface`.
 * @param {Rgba} base
 * @param {Rgba} surface
 * @param {number} dh hue delta in degrees
 * @param {{sat?:number, light?:number, minContrast?:number, fallback?:Rgba}} [opts]
 */
function variant(base, surface, dh, { sat = 0, light = 0, minContrast = 2.4, fallback = null } = {}) {
    const hsl = rgbToHsl(base);
    const s = clamp(hsl.s + sat, 0.18, 0.9);
    let l = clamp(hsl.l + light, 0.12, 0.9);
    let color = hslToRgb(hsl.h + dh, s, l);
    // Walk lightness toward the better pole until the accent reads on the paper.
    for (let i = 0; i < 24 && contrast(color, surface) < minContrast; i += 1) {
        l += luminance(surface) > 0.4 ? -0.035 : 0.035;
        if (l <= 0.1 || l >= 0.92) {
            break;
        }
        color = hslToRgb(hsl.h + dh, s, l);
    }
    if (contrast(color, surface) < minContrast && fallback) {
        return adjustForContrast(fallback, surface, minContrast);
    }
    return color;
}

/** @param {Rgba} color @param {Rgba} surface @param {number} minContrast */
function adjustForContrast(color, surface, minContrast) {
    const hsl = rgbToHsl(color);
    let l = hsl.l;
    let next = color;
    for (let i = 0; i < 24 && contrast(next, surface) < minContrast; i += 1) {
        l += luminance(surface) > 0.4 ? -0.035 : 0.035;
        if (l <= 0.08 || l >= 0.94) {
            break;
        }
        next = hslToRgb(hsl.h, hsl.s, l);
    }
    if (contrast(next, surface) >= minContrast) {
        return next;
    }
    return contrast({ r: 0, g: 0, b: 0, a: 1 }, surface) >= contrast({ r: 255, g: 255, b: 255, a: 1 }, surface)
        ? { r: 0, g: 0, b: 0, a: 1 }
        : { r: 255, g: 255, b: 255, a: 1 };
}

const WHITE = { r: 255, g: 255, b: 255, a: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

/**
 * @param {{bodyColor?:string, blurTint?:string, quoteColor?:string, emColor?:string,
 *          borderColor?:string, shadowColor?:string, underlineColor?:string}} theme
 *        raw --SmartTheme* values
 * @returns {Record<string,string>} CSS custom properties for the Atelier root
 */
export function deriveAdaptivePalette(theme = {}) {
    // --- surface ---------------------------------------------------------
    const tint = parseCssColor(theme.blurTint);
    // When the tint is translucent, composite it over the base the chat itself
    // would show: a dark slate under light text, warm paper under dark text.
    const rawInk = parseCssColor(theme.bodyColor);
    const base = rawInk && luminance(rawInk) > 0.5
        ? { r: 18, g: 18, b: 22, a: 1 }
        : { r: 246, g: 240, b: 230, a: 1 };
    let paper = tint ? composite(tint, base) : base;
    paper = { ...paper, a: 1 };
    const dark = luminance(paper) < 0.42;

    // --- ink -------------------------------------------------------------
    let ink = rawInk ? { ...rawInk, a: 1 } : (dark ? { r: 232, g: 228, b: 220, a: 1 } : { r: 34, g: 28, b: 22, a: 1 });
    if (contrast(ink, paper) < 4.5) {
        ink = contrast(WHITE, paper) >= contrast(BLACK, paper) ? WHITE : BLACK;
    }
    const ink2 = mix(ink, paper, 0.22);
    const ink3 = mix(ink, paper, 0.44);
    const ink4 = mix(ink, paper, 0.62);

    const border = parseCssColor(theme.borderColor);
    const line = border && border.a > 0.02 ? formatRgba(border, Math.max(border.a, 0.12)) : formatRgba(ink, 0.14);
    const line2 = border && border.a > 0.02 ? formatRgba(border, Math.min(1, border.a + 0.12)) : formatRgba(ink, 0.26);

    // --- paper tiers -----------------------------------------------------
    const paper2 = mix(paper, WHITE, dark ? 0.07 : 0.55);
    const paper3 = mix(paper, ink, dark ? 0.04 : 0.05);
    const paperGradA = mix(paper, WHITE, dark ? 0.03 : 0.3);
    const paperGradB = paper;
    const paperGradC = mix(paper, ink, 0.045);

    // --- accents ---------------------------------------------------------
    const quote = parseCssColor(theme.quoteColor);
    const fallbackAccent = dark ? { r: 120, g: 190, b: 165, a: 1 } : { r: 95, g: 115, b: 85, a: 1 };
    let sage = quote ? variant(quote, paper, 0, { minContrast: 2.6, fallback: fallbackAccent }) : fallbackAccent;
    if (contrast(sage, paper) < 2.4) {
        sage = adjustForContrast(sage, paper, 2.6);
    }
    const em = parseCssColor(theme.emColor);
    const terracotta = em && luminance(em) > 0.02
        ? variant(em, paper, 0, { minContrast: 2.4, fallback: { r: 176, g: 91, b: 58, a: 1 } })
        : variant(sage, paper, -40, { sat: 0.1, minContrast: 2.4, fallback: { r: 176, g: 91, b: 58, a: 1 } });
    const plum = variant(sage, paper, 36, { minContrast: 2.2, fallback: { r: 138, g: 86, b: 104, a: 1 } });
    const ochre = variant(sage, paper, 74, { minContrast: 2.2, fallback: { r: 166, g: 124, b: 53, a: 1 } });
    const slate = variant(sage, paper, 180, { sat: -0.05, minContrast: 2.2, fallback: { r: 86, g: 110, b: 128, a: 1 } });
    const green = variant(sage, paper, -92, { minContrast: 2.2, fallback: { r: 95, g: 125, b: 83, a: 1 } });
    const red = variant(sage, paper, 140, { sat: 0.15, minContrast: 2.4, fallback: { r: 168, g: 75, b: 59, a: 1 } });

    const under = parseCssColor(theme.underlineColor);
    const onAccent = contrast(WHITE, sage) >= 4.0 ? { r: 255, g: 253, b: 247, a: 1 } : { r: 8, g: 10, b: 14, a: 1 };

    // --- dark rail (the editorial left column keeps its dark identity) ---
    const rail = dark ? mix(paper, BLACK, 0.38) : mix(paper, { r: 23, g: 19, b: 15, a: 1 }, 0.88);
    const railInk = dark ? ink : { r: 239, g: 228, b: 209, a: 1 };

    return {
        '--k2a-paper': formatRgb(paper),
        '--k2a-paper-2': formatRgb(paper2),
        '--k2a-paper-3': formatRgb(paper3),
        '--k2a-card': formatRgb(paper2),
        '--k2a-card-soft': formatRgb(mix(paper2, paper3, 0.55)),
        '--k2a-card-alpha': rgbTriplet(paper2),
        '--k2a-card-soft-alpha': rgbTriplet(paper3),
        '--k2a-paper-grad-a': formatRgb(paperGradA),
        '--k2a-paper-grad-b': formatRgb(paperGradB),
        '--k2a-paper-grad-c': formatRgb(paperGradC),
        '--k2a-ink': formatRgb(ink),
        '--k2a-ink-2': formatRgb(ink2),
        '--k2a-ink-3': formatRgb(ink3),
        '--k2a-ink-4': formatRgb(ink4),
        '--k2a-ink-rgb': rgbTriplet(ink),
        '--k2a-line': line,
        '--k2a-line-2': line2,
        '--k2a-espresso': formatRgb(ink),
        '--k2a-espresso-2': formatRgb(ink2),
        '--k2a-sage': formatRgb(sage),
        '--k2a-sage-soft': formatRgba(sage, 0.16),
        '--k2a-accent-rgb': rgbTriplet(sage),
        '--k2a-terracotta': formatRgb(terracotta),
        '--k2a-plum': formatRgb(plum),
        '--k2a-ochre': formatRgb(ochre),
        '--k2a-slate': formatRgb(slate),
        '--k2a-green': formatRgb(green),
        '--k2a-red': formatRgb(red),
        '--k2a-on-accent': formatRgb(onAccent),
        '--k2a-rail-a': formatRgb(mix(rail, WHITE, 0.05)),
        '--k2a-rail-b': formatRgb(mix(rail, BLACK, 0.25)),
        '--k2a-rail-c': formatRgb(rail),
        '--k2a-rail-ink': formatRgb(railInk),
        '--k2a-rail-ink-rgb': rgbTriplet(railInk),
        '--k2a-scrim-rgb': rgbTriplet(mix(rail, BLACK, 0.35)),
        ...(under ? { '--k2a-underline': formatRgb(under) } : {}),
    };
}

/** CSS custom properties deriveAdaptivePalette may emit; used to clear them. */
export const ADAPTIVE_VAR_NAMES = [
    '--k2a-paper', '--k2a-paper-2', '--k2a-paper-3', '--k2a-card', '--k2a-card-soft',
    '--k2a-card-alpha', '--k2a-card-soft-alpha', '--k2a-paper-grad-a', '--k2a-paper-grad-b',
    '--k2a-paper-grad-c', '--k2a-ink', '--k2a-ink-2', '--k2a-ink-3', '--k2a-ink-4',
    '--k2a-ink-rgb', '--k2a-line', '--k2a-line-2', '--k2a-espresso', '--k2a-espresso-2',
    '--k2a-sage', '--k2a-sage-soft', '--k2a-accent-rgb', '--k2a-terracotta', '--k2a-plum',
    '--k2a-ochre', '--k2a-slate', '--k2a-green', '--k2a-red', '--k2a-on-accent',
    '--k2a-rail-a', '--k2a-rail-b', '--k2a-rail-c', '--k2a-rail-ink', '--k2a-rail-ink-rgb',
    '--k2a-scrim-rgb', '--k2a-underline',
];
