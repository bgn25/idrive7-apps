'use strict';
/**
 * art.js - the two pictures of the Lights tab, drawn with the kit's shapes (the GPU renderer takes no bitmaps):
 *   sill(cv, G, box, on)    a door sill plate seen from above the door opening, its light strip lit or dark,
 *                           the glow on the floor below it
 *   handle(cv, G, box, on)  a door's flank with its handle, the handle's light under it lit or dark, the
 *                           pool of light on the paint below
 * box = { x, y, w, h }. Plain shapes, no makes or badges.
 */
const WARM = '#ffe2b0';        // the lamps' light (warm white)
const LED = '#fff6e6';
const COOL = '#f2f6ff';      // the light carpet's white

/** A soft pool of light from top down: stacked fading bands, each narrower, so the sides fade too. */
function pool(cv, G, cx, top, w, h, a, c) {
    const n = 18;
    for (let i = 0; i < n; i++) {
        const ww = w * (1 - i * 0.045), hh = h * (1 - i * 0.03);
        cv.gradientRect(cx - ww / 2, top, ww, hh, [[0, G.withAlpha(c || WARM, a / n * 1.5)], [1, G.withAlpha(c || WARM, 0)]]);
    }
}

function inset(cv, G, b) {
    cv.card(b.x, b.y, b.w, b.h, 14, [[0, '#0b0d11'], [1, '#14171d']]);
    cv.strokeRoundRect(b.x, b.y, b.w, b.h, 14, 1, '#ffffff14');
}

// the car's paint (a metallic blue like the owner's X5) and its light and dark sides
const PAINT = ['#3f7cc9', '#24579b', '#153a6d', '#0b2244'];

function sill(cv, G, b, on) {
    inset(cv, G, b);
    // the door opening seen from above: dark carpet behind, the body's blue edge in front
    const cx = b.x + b.w / 2, pw = b.w * 0.84, px = cx - pw / 2;
    const py = b.y + b.h * 0.26, ph = b.h * 0.36;
    cv.card(b.x + 8, b.y + 8, b.w - 16, b.h * 0.2, 8, [[0, '#0a0b0e'], [1, '#121419']]);
    cv.card(b.x + 8, py + ph + 6, b.w - 16, b.h - (py + ph + 6 - b.y) - 8, 8, [[0, PAINT[2]], [0.4, PAINT[3]], [1, '#071328']]);
    cv.fillRect(b.x + 16, py + ph + 8, b.w - 32, 2, G.withAlpha(PAINT[0], 0.6));
    if (on) {
        pool(cv, G, cx, py + ph + 6, pw * 0.95, b.h * 0.3, 0.7);
        G.halo(cv, px, py, pw, ph, 10, WARM, 0.35, 24);
    }
    // the plate: brushed aluminium, a bright top edge, a dark lip at the front
    cv.card(px, py, pw, ph, 10, [[0, '#c3c8cf'], [0.35, '#8d939c'], [0.8, '#5c626b'], [1, '#3a3f46']]);
    cv.fillRect(px + 10, py + 1, pw - 20, 2, '#ffffff70');
    for (let i = 1; i < 7; i++) cv.fillRect(px + 14, py + 6 + i * (ph - 18) / 7, pw - 28, 1, '#ffffff12');
    cv.card(px + 4, py + ph - 9, pw - 8, 8, 4, [[0, '#2a2e34'], [1, '#121418']]);
    // the lit inlay across the middle of the plate
    const sx = px + pw * 0.12, sw = pw * 0.76, sy = py + ph * 0.36, sh = Math.max(10, ph * 0.22);
    cv.roundRect(sx - 4, sy - 4, sw + 8, sh + 8, (sh + 8) / 2, '#2b2f36');
    if (on) {
        G.halo(cv, sx, sy, sw, sh, sh / 2, WARM, 1, 18);
        cv.roundRect(sx, sy, sw, sh, sh / 2, LED);
        cv.roundRect(sx + 8, sy + sh * 0.32, sw - 16, sh * 0.36, sh * 0.18, '#ffffff');
    } else {
        cv.roundRect(sx, sy, sw, sh, sh / 2, '#1a1d22');
        cv.fillRect(sx + sh / 2, sy + 1, sw - sh, 1, '#ffffff1a');
    }
}

function handle(cv, G, b, on) {
    inset(cv, G, b);
    // the door in the car's blue: lighter above the shoulder line, darker below, the line's crease across
    const dx = b.x + 8, dy = b.y + 8, dw = b.w - 16, dh = b.h - 16, line = dy + dh * 0.3;
    cv.card(dx, dy, dw, dh, 10, [[0, PAINT[0]], [0.28, PAINT[1]], [0.31, PAINT[2]], [0.7, PAINT[3]], [1, '#081831']]);
    cv.fillRect(dx + 10, line, dw - 20, 2, G.withAlpha('#cfe3ff', 0.55));
    cv.fillRect(dx + 10, line + 2, dw - 20, 3, '#00000055');
    const hw = b.w * 0.44, hh = Math.max(30, b.h * 0.2), hx = b.x + (b.w - hw) / 2, hy = line + dh * 0.12;
    // the light on the paint under the handle
    if (on) {
        pool(cv, G, hx + hw / 2, hy + hh + 2, hw * 1.3, b.h * 0.5, 0.85);
        G.halo(cv, hx + hw * 0.1, hy + hh - 2, hw * 0.8, 6, 3, WARM, 1, 20);
    }
    // the handle: painted like the door, its shadow under it, a highlight along its top
    cv.roundRect(hx - 2, hy + 6, hw + 4, hh, hh / 2, '#00000080');
    cv.card(hx, hy, hw, hh, hh / 2, [[0, '#6aa2e6'], [0.3, PAINT[1]], [0.75, PAINT[2]], [1, PAINT[3]]]);
    cv.roundRect(hx + hh * 0.5, hy + 3, hw - hh, 3, 1.5, G.withAlpha('#ffffff', 0.75));
    cv.roundRect(hx + hw - hh * 1.1, hy + hh * 0.35, hh * 0.5, hh * 0.3, hh * 0.15, '#0a1a33');   // the key-less sensor
    // the LED under the handle
    cv.roundRect(hx + hw * 0.14, hy + hh + 1, hw * 0.72, 4, 2, on ? LED : '#0b1730');
}

/**
 * car(cv, G, box, { sills, handles }): a generic SUV seen from its left side (no make's grille or badges), in the
 * owner's blue, on the ground. sills lit: the light carpet's stripes on the ground under the front door, fanned out
 * like the car's own projector; handles lit: both handles glowing, the light on the paint under them.
 */
function car(cv, G, b, lit) {
    const RINGS = 6, RY = 0.25, CARPET = (34 + (RINGS - 1) * 24 + 11) * RY + 4;
    const H = Math.min(b.h - 8 - CARPET, b.w * 0.6 / 2.55), L = H * 2.55;
    const x0 = b.x + (b.w - L) / 2, ground = b.y + 4 + H;
    const P = (u, v) => [x0 + u * L, ground - H + v * H];        // u 0 front .. 1 rear, v 0 roof .. 1 ground
    const ln = (a, c, w, col) => cv.line(a[0], a[1], c[0], c[1], w, col);
    // the car's shadow on the ground
    cv.roundRect(x0 + L * 0.03, ground - 8, L * 0.94, 14, 7, '#000000a0');
    // the light carpet, on the ground under the front door
    if (lit.sills) {
        const [cx] = P(0.44, 1), cy = ground + 1;
        pool(cv, G, cx, ground - 2, 200, 22, 0.45);
        for (let k = 0; k < RINGS; k++) {
            const r0 = 34 + k * 24, r1 = r0 + 11, a = 0.9 * (1 - k / (RINGS + 1.5));
            const pts = [];
            for (let i = 0; i <= 28; i++) { const t = Math.PI * (0.05 + 0.9 * i / 28); pts.push([cx + Math.cos(t) * r1 * 1.3, cy + Math.sin(t) * r1 * RY]); }
            for (let i = 28; i >= 0; i--) { const t = Math.PI * (0.05 + 0.9 * i / 28); pts.push([cx + Math.cos(t) * r0 * 1.3, cy + Math.sin(t) * r0 * RY]); }
            cv.fill(pts, G.withAlpha(WARM, a));
        }
    }
    // the body: a tall, square-shouldered SUV, the hatch near upright
    cv.fill([P(0.012, 0.8), P(0.0, 0.62), P(0.004, 0.45), P(0.03, 0.4), P(0.28, 0.355), P(0.4, 0.085), P(0.45, 0.05), P(0.86, 0.05),
        P(0.925, 0.09), P(0.955, 0.33), P(0.985, 0.4), P(0.996, 0.72), P(0.976, 0.83), P(0.03, 0.83)], PAINT[2]);
    // the paint's light: bright above the belt, the shoulder's crease, darker low down
    cv.fill([P(0.004, 0.45), P(0.03, 0.4), P(0.28, 0.355), P(0.96, 0.345), P(0.985, 0.4), P(0.988, 0.5), P(0.006, 0.52)], PAINT[1]);
    cv.fill([P(0.03, 0.4), P(0.28, 0.355), P(0.96, 0.345), P(0.975, 0.375), P(0.02, 0.43)], PAINT[0]);
    ln(P(0.01, 0.52), P(0.985, 0.5), 2, G.withAlpha('#d6e8ff', 0.55));
    cv.fill([P(0.02, 0.7), P(0.98, 0.7), P(0.976, 0.83), P(0.03, 0.83)], PAINT[3]);
    // the windows and pillars (glass dark, a sky reflection across the front one)
    cv.fill([P(0.33, 0.35), P(0.415, 0.1), P(0.455, 0.08), P(0.84, 0.08), P(0.895, 0.11), P(0.925, 0.335)], '#070d18');
    cv.fill([P(0.35, 0.335), P(0.425, 0.115), P(0.46, 0.1), P(0.565, 0.1), P(0.565, 0.335)], '#152238');
    cv.fill([P(0.585, 0.335), P(0.585, 0.1), P(0.745, 0.1), P(0.745, 0.335)], '#152238');
    cv.fill([P(0.765, 0.335), P(0.765, 0.1), P(0.83, 0.1), P(0.88, 0.13), P(0.905, 0.33)], '#152238');
    ln(P(0.37, 0.25), P(0.53, 0.13), 3, '#ffffff1e');
    // the mirror
    cv.fill([P(0.335, 0.345), P(0.31, 0.3), P(0.355, 0.285), P(0.37, 0.335)], PAINT[1]);
    // the doors' gaps, the sill under them
    [[0.3, 0.31], [0.575, 0.575], [0.755, 0.76]].forEach(([u0, u1]) => cv.polyline([P(u0, 0.36), P(u1, 0.8)], 2, '#04101f'));
    cv.fill([P(0.25, 0.8), P(0.74, 0.8), P(0.73, 0.87), P(0.26, 0.87)], '#081224');
    ln(P(0.26, 0.8), P(0.73, 0.8), 2, G.withAlpha('#9fc4ff', 0.3));
    // the lights: a thin white line at the front, red at the rear; a low intake, no grille of a make
    cv.polyline([P(0.004, 0.46), P(0.07, 0.43), P(0.1, 0.43)], 4, '#e0ecff');
    cv.polyline([P(0.955, 0.36), P(0.99, 0.42)], 7, '#c0141e');
    cv.polyline([P(0.01, 0.68), P(0.07, 0.68)], 4, '#081224');
    // the wheels: the arch, the tyre, the rim and its spokes
    [0.175, 0.81].forEach((u) => {
        const r = H * 0.235, [wx] = P(u, 1), wy = ground - r;
        cv.circle(wx, wy, r * 1.14, '#050912');
        cv.circle(wx, wy, r, '#101216');
        cv.circle(wx, wy, r * 0.72, '#9aa0a9');
        cv.circle(wx, wy, r * 0.65, '#23272e');
        for (let i = 0; i < 10; i++) {
            const t = i * Math.PI / 5;
            cv.line(wx + Math.cos(t) * r * 0.17, wy + Math.sin(t) * r * 0.17, wx + Math.cos(t) * r * 0.65, wy + Math.sin(t) * r * 0.65, r * 0.075, '#b3b9c2');
        }
        cv.circle(wx, wy, r * 0.17, '#5c626b');
    });
    // the handles: painted, the LED under them and its light on the door when lit
    [0.5, 0.715].forEach((u) => {
        const [hx, hy] = P(u, 0.45), hw = L * 0.058, hh = Math.max(6, H * 0.04);
        if (lit.handles) {
            pool(cv, G, hx, hy + hh, hw * 2.2, H * 0.2, 0.9);
            G.halo(cv, hx - hw / 2, hy + hh - 2, hw, 4, 2, WARM, 1, 12);
        }
        cv.roundRect(hx - hw / 2, hy + 3, hw, hh, hh / 2, '#00000070');
        cv.roundRect(hx - hw / 2, hy, hw, hh, hh / 2, PAINT[0]);
        cv.roundRect(hx - hw / 2 + 3, hy + 1, hw - 6, 2, 1, '#ffffff90');
        cv.roundRect(hx - hw / 2 + 3, hy + hh, hw - 6, 3, 1.5, lit.handles ? LED : '#061428');
    });
}

/**
 * photo(cv, G, box, { sills, handles }): the owner's car (car_img.js, from their photo) on the ground, the light
 * carpet under the front door when sills are lit, the handles' LEDs and their light on the paint when handles are.
 * The picture is a cached layer (drawn once); the software renderer gets it as pixels (as live_adjustments does).
 */
function photo(cv, G, b, lit) {
    const IMG = require('./car_img');
    const { Canvas } = require('./kit/canvas');
    const S = IMG.SPOTS, RINGS = 6, RY = 0.25;
    const ix = Math.round(b.x + (b.w - IMG.LW) / 2), iy = Math.round(b.y + 4);
    const ground = iy + S.ground;
    // a soft shadow under the car, as in a studio picture
    for (let i = 8; i >= 0; i--) {
        const d = i * 5;
        cv.roundRect(ix + IMG.LW * 0.06 - d, ground - 8 - d * 0.25, IMG.LW * 0.88 + 2 * d, 14 + d * 0.5, 7 + d * 0.25, G.withAlpha('#000000', i ? 0.09 : 0.5));
    }
    // the light carpet on the ground: white stripes that leave the sill under the front door and sweep out and back
    // along the floor towards the rear, brightest at the car, fading as they go (as the car's own projector draws it)
    if (lit.sills) {
        const dir = S.rear || -1;                         // the rear is to the left in this picture
        const cx = ix + S.carpet[0], gy = iy + S.carpet[1];
        // nested quarter-ellipses round a point at the front door's sill: each leaves the sill further back and
        // curves out onto the floor; brightest where it leaves the car, fading out on the floor
        const N = 7, SEG = 24, C = cx + dir * 150;
        for (let k = 0; k < N; k++) {
            const rx = 46 + k * 30, ry = 9 + k * 7.6, w = 4 + k * 0.7;
            const pt = (u) => { const th = Math.PI / 2 * (1 - u * 0.92); return [C - dir * rx * Math.sin(th), gy + ry * Math.cos(th)]; };
            for (let i = 0; i < SEG; i++) {
                const u0 = i / SEG, u1 = (i + 1) / SEG;
                const a = (1 - k / (N + 4)) * Math.pow(1 - u0, 1.25);
                const p0 = pt(u0), p1 = pt(u1);
                cv.fill([[p0[0], p0[1] - w / 2], [p1[0], p1[1] - w / 2], [p1[0], p1[1] + w / 2], [p0[0], p0[1] + w / 2]], G.withAlpha(COOL, a));
            }
        }
        // the soft white of the floor around the bands, at the sill
        pool(cv, G, cx + dir * 60, gy - 3, 260, 26, 0.22, COOL);
    }
    const pic = G.layer('sill_lights_car', IMG.LW, IMG.LH, (c) => IMG.draw(c), cv.textScale);
    if (pic && !pic.carSoft) {
        let px = null;
        Object.defineProperty(pic, 'soft', {
            configurable: true, enumerable: true,
            get() { if (!px) px = IMG.soft(new Canvas(pic.w, pic.h)); return px; },
            set(v) { px = v; },
        });
        pic.carSoft = true;
    }
    cv.blit(pic, ix, iy);
    // the handles' LEDs, and their light on the door under them
    if (lit.handles) {
        S.handles.forEach((h) => {
            const x = ix + h.x, y = iy + h.y;
            // the light on the paint: soft rounded layers, wider and fainter going down
            for (let i = 7; i >= 1; i--) {
                const d = i * 1.7;
                cv.roundRect(x + 4 - d, y - 2, h.w - 8 + 2 * d, 4 + d * 1.5, 2 + d, G.withAlpha(WARM, 0.09));
            }
            G.halo(cv, x + 2, y - 2, h.w - 4, 3, 1.5, WARM, 1, 8);
            cv.roundRect(x + 3, y - 2, h.w - 6, 3, 1.5, LED);
        });
    }
}

module.exports = { sill, handle, car, photo, WARM };
