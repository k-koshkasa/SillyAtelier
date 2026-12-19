/**
 * Header drag for a floating window.
 *
 * ST's own `dragElement()` only starts a drag when the *exact* event target
 * carries `.drag-grabber` (a 14 px corner icon), so a header with a title in it
 * feels dead: the click lands on the span, not on the grip. This handles the
 * whole handle element instead, with pointer events so mouse, pen and touch all
 * work, clamped so the window can never be lost off-screen.
 *
 * `clampWindowPosition` is pure and unit-tested in test/drag.test.mjs;
 * `makeWindowDraggable` wires the DOM and is exercised in a browser harness.
 */

/**
 * Keep a window inside the viewport while allowing it to hang partly off the
 * right/bottom edge (a window pushed fully off-screen is unrecoverable, so at
 * least `minVisibleX` px stay on screen horizontally and the header stays
 * reachable vertically).
 *
 * @param {object} input
 * @param {number} input.left proposed left, px
 * @param {number} input.top proposed top, px
 * @param {number} input.width window width, px
 * @param {number} input.height window height, px
 * @param {number} input.viewportWidth
 * @param {number} input.viewportHeight
 * @param {number} [input.minVisibleX] px of the window that must stay on screen
 * @param {number} [input.minVisibleY] px of the header that must stay on screen
 * @returns {{left: number, top: number}}
 */
export function clampWindowPosition({
    left,
    top,
    width,
    height,
    viewportWidth,
    viewportHeight,
    minVisibleX = 60,
    minVisibleY = 40,
}) {
    const maxLeft = Math.max(0, viewportWidth - minVisibleX);
    const minLeft = Math.min(0, minVisibleX - width);
    const maxTop = Math.max(0, viewportHeight - minVisibleY);
    const clampedLeft = Math.min(Math.max(Math.round(left), Math.round(minLeft)), Math.round(maxLeft));
    // The header must stay on screen: no negative top, and not below the fold.
    const clampedTop = Math.min(Math.max(Math.round(top), 0), Math.round(Math.max(0, maxTop)));
    // Never let a stale height/width push the result out of bounds.
    if (!Number.isFinite(clampedLeft) || !Number.isFinite(clampedTop)) {
        return { left: 0, top: 0 };
    }
    void width;
    void height;
    return { left: clampedLeft, top: clampedTop };
}

/**
 * Which edge a dragged window is "thrown" against. A release within `edge`
 * pixels of the left or right viewport edge asks the shell to dock there.
 *
 * @param {{left:number, top:number, width:number, height:number, viewportWidth:number, viewportHeight:number, edge?:number}} input
 * @returns {'left'|'right'|null}
 */
export function detectEdgeSnap({ left, top, width, viewportWidth, edge = 28 }) {
    if (![left, width, viewportWidth].every(Number.isFinite)) {
        return null;
    }
    void top;
    if (left <= edge) {
        return 'left';
    }
    if (left + width >= viewportWidth - edge) {
        return 'right';
    }
    return null;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.win the floating window
 * @param {HTMLElement} options.handle the drag handle (the header)
 * @param {string} [options.ignoreSelector] clicks on these elements never drag
 * @param {() => boolean} [options.isEnabled] false on touch layouts where the
 *   window is full-screen and cannot be moved
 * @param {() => void} [options.onStart] fired on pointer down before the drag
 *   reads the starting rect (free a docked window here)
 * @param {(pos: {left: number, top: number}) => void} [options.onEnd] persist
 * @returns {{destroy: () => void}}
 */
export function makeWindowDraggable({
    win,
    handle,
    ignoreSelector = '',
    isEnabled = () => true,
    onStart = () => {},
    onEnd = () => {},
}) {
    /** @type {{dx: number, dy: number, pointerId: number}|null} */
    let drag = null;

    /**
     * @param {PointerEvent} event
     */
    const onDown = (event) => {
        if (!isEnabled() || event.button !== 0) {
            return;
        }
        // Element, not HTMLElement: the buttons' icons are SVG nodes, and an
        // <svg> is not an HTMLElement. Treating those as "no target" skipped
        // the ignoreSelector check and started a drag on pointerdown, which
        // captured the pointer on the frame and swallowed the click — so in
        // side mode the header buttons only worked when the click missed the
        // glyph and hit the button's padding.
        const target = event.target instanceof Element ? event.target : null;
        if (ignoreSelector && target?.closest(ignoreSelector)) {
            return;
        }
        // Let the owner free a docked window (write inline rect + persist
        // floated state) before the drag reads the starting rectangle.
        onStart();
        const rect = win.getBoundingClientRect();
        drag = {
            dx: event.clientX - rect.left,
            dy: event.clientY - rect.top,
            pointerId: event.pointerId,
        };
        win.dataset.dragging = '1';
        try {
            win.setPointerCapture(event.pointerId);
        }
        catch {
            // capture is a nicety; the listeners still fire without it
        }
        event.preventDefault();
    };

    /**
     * @param {PointerEvent} event
     */
    const onMove = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }
        const rect = win.getBoundingClientRect();
        const next = clampWindowPosition({
            left: event.clientX - drag.dx,
            top: event.clientY - drag.dy,
            width: rect.width,
            height: rect.height,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
        });
        win.style.left = `${next.left}px`;
        win.style.top = `${next.top}px`;
        event.preventDefault();
    };

    /**
     * @param {PointerEvent} event
     */
    const onUp = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) {
            return;
        }
        drag = null;
        delete win.dataset.dragging;
        try {
            win.releasePointerCapture(event.pointerId);
        }
        catch {
            // already released
        }
        onEnd({
            left: Number.parseInt(win.style.left, 10) || 0,
            top: Number.parseInt(win.style.top, 10) || 0,
        });
    };

    handle.addEventListener('pointerdown', onDown);
    win.addEventListener('pointermove', onMove);
    win.addEventListener('pointerup', onUp);
    win.addEventListener('pointercancel', onUp);

    return {
        destroy() {
            handle.removeEventListener('pointerdown', onDown);
            win.removeEventListener('pointermove', onMove);
            win.removeEventListener('pointerup', onUp);
            win.removeEventListener('pointercancel', onUp);
            drag = null;
        },
    };
}
