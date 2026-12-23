'use strict';
/**
 * view.js - the Trapa screen, a pure draw(cv, G, t, v, act): the car seen from above (nose left), its panoramic
 * roof with the sliding front glass and the roller blind under it, the two states beside it and the two buttons.
 *
 *   v = { source: 'sim' | 'car', glass: 0..1 | null, blind: 0..1 | null, tilt, moving: { glass, blind }, note, busy }
 *   act = { glass(), blind() }
 *
 * Text is plain ASCII on the canvas (the kit's atlases have no Romanian diacritics). GPU-safe: roundRect,
 * strokeRoundRect, convex quads, lines and text only.
 */

const W = 1600, H = 520;

const C = {
    body: '#3a4049', bodyHi: '#444b55', edge: '#15181c', roof: '#2f353d', glassDark: '#0b1118',
    cabin: '#141414', seat: '#5a4636', seatEdge: '#7a604a', blind: '#bfb5a4', blindLine: '#a59a88',
    glass: '#4f86b866', glassEdge: '#9cc6ea', shine: '#ffffff26', frame: '#8a939e', open: '#2fd27a',
};

const pct = (x) => Math.round(x * 100);

function stateText(part, pos, moving, tilt) {
    if (pos === null || pos === undefined) return 'Necunoscut';
    if (part === 'glass' && tilt) return 'Inclinata';
    if (moving) return pct(pos) + '%';
    if (pos <= 0.02) return 'Inchisa';
    if (pos >= 0.98) return 'Deschisa';
    return 'Deschisa ' + pct(pos) + '%';
}

function buttonLabel(part, pos, moving) {
    const what = part === 'glass' ? 'trapa' : 'perdeaua';
    if (moving) return 'Stop';
    if (pos !== null && pos !== undefined && pos > 0.02) return 'Inchide ' + what;
    return 'Deschide ' + what;
}

/* ---------- the car from above (an X5 G05 silhouette, nose left), all polygons: GPU-safe (triangulated) ---------- */

/**
 * The body outline: a superellipse, rounder at the nose than at the tail, with a slight waist and wheel-arch
 * shoulders. Returns [[x, y]] around the car; u = 0 nose .. 1 tail, s = -1 left .. 1 right (half-widths).
 */
function outline(X, Y, inset, n) {
    const pts = [];
    n = n || 96;
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2;
        const c = Math.cos(th), sn = Math.sin(th);
        const p = c < 0 ? 4.2 : 6.5;                    // nose rounder, tail squarer (an SUV)
        const ux = Math.sign(c) * Math.pow(Math.abs(c), 2 / p);
        const uy = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / 6);
        const u = (ux + 1) / 2;
        // waist between the axles, shoulders over the wheels
        const prof = 1 - 0.03 * Math.exp(-Math.pow((u - 0.5) / 0.16, 2))
            + 0.012 * Math.exp(-Math.pow((u - 0.2) / 0.07, 2)) + 0.012 * Math.exp(-Math.pow((u - 0.8) / 0.07, 2));
        const k = 1 - inset;
        pts.push([X(0.5 + (u - 0.5) * (1 - inset * 0.55)), Y(uy * prof * k)]);
    }
    return pts;
}
/** The points of outline() between two angles (radians), for lamps that follow the body's corners. */
function arcPts(X, Y, inset, a0, a1, steps) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
        const th = a0 + (a1 - a0) * (i / steps);
        const c = Math.cos(th), sn = Math.sin(th);
        const p = c < 0 ? 4.2 : 6.5;
        const ux = Math.sign(c) * Math.pow(Math.abs(c), 2 / p);
        const uy = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / 6);
        const u = (ux + 1) / 2;
        pts.push([X(0.5 + (u - 0.5) * (1 - inset * 0.55)), Y(uy * (1 - inset))]);
    }
    return pts;
}
/** A strip along the body edge between two angles: a lamp. */
function strip(cv, X, Y, a0, a1, i0, i1, c) {
    const outer = arcPts(X, Y, i0, a0, a1, 14), inner = arcPts(X, Y, i1, a0, a1, 14).reverse();
    cv.fill(outer.concat(inner), c);
}
/** A rounded box in car units (u0..u1 along, s0..s1 across) as a superellipse polygon. */
function pill(X, Y, u0, u1, s0, s1, p, taper) {
    const pts = [], n = 56, cu = (u0 + u1) / 2, cs = (s0 + s1) / 2, hu = (u1 - u0) / 2, hs = (s1 - s0) / 2;
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2, c = Math.cos(th), sn = Math.sin(th);
        const ux = Math.sign(c) * Math.pow(Math.abs(c), 2 / p), uy = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / p);
        const tp = taper ? 1 - taper * (1 - ux) / 2 : 1;           // narrower toward the front (u0)
        pts.push([X(cu + ux * hu), Y(cs + uy * hs * tp)]);
    }
    return pts;
}

function drawCar(cv, t, x0, cy, L, Wd, v) {
    const X = (u) => x0 + u * L, Y = (s) => cy + s * Wd / 2;
    const rect = (u0, u1, s0, s1, r, c) => cv.roundRect(X(u0), Y(s0), X(u1) - X(u0), Y(s1) - Y(s0), r, c);

    // shadow
    cv.fill(outline((u) => X(u) + 6, (s) => Y(s * 1.04) + 10, 0), '#00000066');
    // mirrors (behind the body edge)
    for (const sg of [-1, 1]) {
        cv.fill([[X(0.3), Y(sg * 0.9)], [X(0.36), Y(sg * 0.92)], [X(0.355), Y(sg * 1.16)], [X(0.325), Y(sg * 1.18)], [X(0.305), Y(sg * 1.12)]], '#00000055');
        cv.fill([[X(0.305), Y(sg * 0.9)], [X(0.355), Y(sg * 0.92)], [X(0.35), Y(sg * 1.13)], [X(0.325), Y(sg * 1.15)], [X(0.31), Y(sg * 1.1)]], C.edge);
        cv.fill([[X(0.31), Y(sg * 0.93)], [X(0.35), Y(sg * 0.94)], [X(0.345), Y(sg * 1.1)], [X(0.327), Y(sg * 1.12)], [X(0.315), Y(sg * 1.08)]], C.body);
    }
    // body: edge, paint, a lighter crown along the middle
    cv.fill(outline(X, Y, 0), C.edge);
    cv.fill(outline(X, Y, 0.025), C.body);
    // a soft sheen toward the middle: a few faint layers instead of one hard shape
    cv.fill(outline(X, Y, 0.12), '#ffffff06');
    cv.fill(outline(X, Y, 0.24), '#ffffff06');
    cv.fill(outline(X, Y, 0.36), '#ffffff06');
    // bonnet: two creases and the bonnet's rear edge under the windscreen
    cv.polyline([[X(0.05), Y(-0.42)], [X(0.16), Y(-0.36)], [X(0.29), Y(-0.33)]], 2, '#ffffff1c');
    cv.polyline([[X(0.05), Y(0.42)], [X(0.16), Y(0.36)], [X(0.29), Y(0.33)]], 2, '#ffffff1c');
    // headlights: on the front corners, swept back along the wings; a running-light line inside
    for (const sg of [-1, 1]) {
        const P = (pts) => pts.map(([u, q]) => [X(u), Y(sg * q)]);
        cv.fill(P([[0.014, 0.46], [0.022, 0.66], [0.045, 0.8], [0.085, 0.88], [0.13, 0.9], [0.125, 0.82], [0.08, 0.74], [0.052, 0.6], [0.045, 0.46]]), '#12161c');
        cv.polyline(P([[0.03, 0.5], [0.04, 0.66], [0.065, 0.78], [0.115, 0.85]]), 3, '#d8ecffdd');
        cv.polyline(P([[0.02, 0.47], [0.028, 0.66], [0.05, 0.79], [0.09, 0.865]]), 1.5, '#ffffff33');
    }
    // tail lights: thin, round the rear corners and in along the tailgate
    for (const sg of [-1, 1]) {
        const P = (pts) => pts.map(([u, q]) => [X(u), Y(sg * q)]);
        cv.fill(P([[0.988, 0.42], [0.984, 0.66], [0.968, 0.8], [0.93, 0.89], [0.895, 0.9], [0.9, 0.84], [0.945, 0.76], [0.962, 0.62], [0.966, 0.42]]), '#5c0a0f');
        cv.polyline(P([[0.977, 0.44], [0.974, 0.64], [0.958, 0.78], [0.915, 0.86]]), 3, '#ff3a3add');
    }

    // glasshouse: windscreen, side windows and rear window around the roof
    cv.fill(pill(X, Y, 0.3, 0.875, -0.82, 0.82, 4.5, 0.1), C.glassDark);
    cv.line(X(0.33), Y(-0.5), X(0.375), Y(-0.1), 3, C.shine);
    // roof
    cv.fill(pill(X, Y, 0.385, 0.82, -0.72, 0.72, 6, 0.04), C.roof);
    // roof rails
    cv.line(X(0.41), Y(-0.67), X(0.795), Y(-0.67), 4, '#aab2bb');
    cv.line(X(0.41), Y(0.67), X(0.795), Y(0.67), 4, '#aab2bb');

    // --- the panoramic roof: opening u U0 .. U1, s -S .. S ---
    const U0 = 0.425, UM = 0.6, U1 = 0.785, S = 0.6;
    rect(U0, U1, -S, S, 6, C.cabin);
    const seat = (u0, u1, s0, s1) => { rect(u0, u1, s0, s1, 10, C.seatEdge); rect(u0 + 0.004, u1 - 0.004, s0 + 0.03, s1 - 0.03, 8, C.seat); };
    seat(0.455, 0.55, -0.52, -0.1);
    seat(0.455, 0.55, 0.1, 0.52);
    seat(0.63, 0.73, -0.54, 0.54);
    cv.line(X(0.665), Y(-0.18), X(0.665), Y(0.18), 3, '#00000055');

    // the blind: rolls up toward the rear, so it uncovers from the front edge back
    const b = v.blind === null || v.blind === undefined ? 0 : v.blind;
    const bStart = U0 + b * (U1 - U0);
    if (bStart < U1 - 0.002) {
        rect(bStart, U1, -S, S, 4, C.blind);
        for (let u = bStart + 0.012; u < U1; u += 0.018) cv.line(X(u), Y(-S + 0.02), X(u), Y(S - 0.02), 1, C.blindLine);
        cv.line(X(bStart), Y(-S), X(bStart), Y(S), 4, '#8d8170');
    }
    // the fixed rear glass
    rect(UM + 0.005, U1, -S, S, 5, C.glass);
    cv.line(X(UM + 0.03), Y(-0.42), X(UM + 0.08), Y(0.1), 3, C.shine);
    // the sliding front glass: slides back over the rear glass as it opens
    const g = v.glass === null || v.glass === undefined ? 0 : v.glass;
    const shift = g * (UM - U0 - 0.01);
    const gu0 = U0 + shift, gu1 = UM + shift;
    cv.roundRect(X(gu0) + 3, Y(-S) + 5, X(gu1) - X(gu0), Y(S) - Y(-S), 6, '#00000066');
    rect(gu0, gu1, -S, S, 6, C.glass);
    cv.strokeRoundRect(X(gu0), Y(-S), X(gu1) - X(gu0), Y(S) - Y(-S), 6, v.tilt ? 3 : 1.5, v.tilt ? C.open : C.glassEdge);
    cv.line(X(gu0 + 0.025), Y(-0.45), X(gu0 + 0.075), Y(0.12), 3, C.shine);
    cv.line(X(gu0 + 0.05), Y(-0.47), X(gu0 + 0.09), Y(-0.05), 2, C.shine);
    cv.strokeRoundRect(X(U0) - 3, Y(-S) - 3, X(U1) - X(U0) + 6, Y(S) - Y(-S) + 6, 8, 2, C.frame);
    if (g > 0.02) cv.line(X(U0) + 2, Y(-S) + 4, X(U0) + 2, Y(S) - 4, 4, C.open);
}

function column(cv, G, t, x, title, text, sub, colour) {
    cv.text(title, x, G.TOP + 92, 26, t.dim, { align: 'center', font: 'bold', spacing: 0.25, literal: true });
    cv.text(text, x, G.TOP + 148, 40, colour, { align: 'center', font: 'bold', literal: true });
    if (sub) cv.text(sub, x, G.TOP + 184, 18, t.dim, { align: 'center', font: 'label', literal: true });
}

function draw(cv, G, t, v, act) {
    act = act || {};
    cv.clear(t.bg);
    const live = v.source === 'car';
    G.frame(cv, t, ['Trapa'], 0, live ? [] : [{ text: 'SIMULARE', color: t.warn || '#d29922' }]);
    G.panel(cv, t, 24, G.TOP, W - 48, G.BOTTOM - G.TOP, null);
    const bottom = G.pageBottom(cv) - (cv.own ? G.MARGIN : 0);
    const btnTop = cv.own ? bottom - 56 : bottom;

    // the car in the middle, as large as the room above the note allows
    const top = G.TOP + 14, low = btnTop - 62;
    const Wd = Math.min(300, low - top), L = Wd * 2.45;
    drawCar(cv, t, (W - L) / 2, top + (low - top) / 2, L, Wd, v);

    // the two states either side
    const glassCol = v.glass > 0.02 ? (t.go || C.open) : t.text;
    const blindCol = v.blind > 0.02 ? (t.go || C.open) : t.text;
    column(cv, G, t, 200, 'TRAPA', stateText('glass', v.glass, v.moving && v.moving.glass, v.tilt),
        v.moving && v.moving.glass ? (v.glassTo > 0.5 ? 'se deschide' : 'se inchide') : '', glassCol);
    column(cv, G, t, W - 200, 'PERDEA', stateText('blind', v.blind, v.moving && v.moving.blind),
        v.moving && v.moving.blind ? (v.blindTo > 0.5 ? 'se deschide' : 'se inchide') : '', blindCol);

    // in car mode: what the car answered, on screen so it can be photographed (the log file is out of reach)
    if (live && v.diag) {
        const lines = v.diag.slice(0, 11);
        lines.forEach((ln, i) => cv.text(ln, 40, G.TOP + 222 + i * 20, 15, i === 0 ? t.text : t.dim, { font: 'label', literal: true }));
    }

    // the note: what just happened, or what this mode does
    const note = v.note || (live ? '' : 'Simulare: nimic nu e trimis la masina.');
    cv.text(note, W / 2, btnTop - 18, 19, v.noteWarn ? (t.warn || '#d29922') : t.dim, { align: 'center', font: 'label', literal: true });

    // the two buttons (drawn here where the kit runs the screen; elsewhere the HMI bar has them)
    const bw = 330, bh = 56, gap = 40, by = btnTop, fw = 170, fgap = 30;
    const extra = v.showFull ? fw + fgap : 0;
    const bx = (W - (2 * bw + gap + extra)) / 2 + extra;
    const mg = v.moving && v.moving.glass, mb = v.moving && v.moving.blind;
    if (v.showFull) G.button(cv, t, bx - extra, by, fw, bh, 'Complet 100%', act.full, { key: 'tr_full' });
    G.button(cv, t, bx, by, bw, bh, buttonLabel('glass', v.glass, mg || mb), act.glass,
        Object.assign({ key: 'tr_glass' }, mg ? { color: t.crit || '#ef2b2d', primary: true } : {}));
    G.button(cv, t, bx + bw + gap, by, bw, bh, buttonLabel('blind', v.blind, mg || mb), act.blind,
        Object.assign({ key: 'tr_blind' }, mb ? { color: t.crit || '#ef2b2d', primary: true } : {}));
    return cv;
}

module.exports = { draw, drawCar, stateText, buttonLabel, W, H };
