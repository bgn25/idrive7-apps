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
    body: '#2b3036', bodyEdge: '#4a525c', hood: '#262a30', glassDark: '#0d1620', windshield: '#16283a',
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

/** The car from above in the box x0..x0+L, centred on cy, Wd wide. u: 0 nose .. 1 tail, s: -1 left .. 1 right. */
function drawCar(cv, t, x0, cy, L, Wd, v) {
    const X = (u) => x0 + u * L, Y = (s) => cy + s * Wd / 2;
    const rect = (u0, u1, s0, s1, r, c) => cv.roundRect(X(u0), Y(s0), X(u1) - X(u0), Y(s1) - Y(s0), r, c);

    // shadow, mirrors, body
    cv.roundRect(X(0.01), Y(-1.04), L * 0.99, Wd * 1.1, Wd * 0.34, '#00000055');
    cv.quad([[X(0.30), Y(-0.92)], [X(0.355), Y(-0.92)], [X(0.345), Y(-1.13)], [X(0.31), Y(-1.12)]], C.bodyEdge);
    cv.quad([[X(0.30), Y(0.92)], [X(0.355), Y(0.92)], [X(0.345), Y(1.13)], [X(0.31), Y(1.12)]], C.bodyEdge);
    cv.roundRect(X(0), Y(-1), L, Wd, Wd * 0.32, C.bodyEdge);
    cv.roundRect(X(0.004), Y(-0.985), L * 0.992, Wd * 0.985, Wd * 0.31, C.body);
    // bonnet lines, tailgate
    cv.line(X(0.05), Y(-0.45), X(0.27), Y(-0.55), 2, '#ffffff14');
    cv.line(X(0.05), Y(0.45), X(0.27), Y(0.55), 2, '#ffffff14');
    rect(0.885, 0.975, -0.7, 0.7, 10, C.hood);
    // headlights / tail lights
    cv.quad([[X(0.012), Y(-0.78)], [X(0.06), Y(-0.86)], [X(0.065), Y(-0.6)], [X(0.02), Y(-0.55)]], '#cfe6ff99');
    cv.quad([[X(0.012), Y(0.78)], [X(0.06), Y(0.86)], [X(0.065), Y(0.6)], [X(0.02), Y(0.55)]], '#cfe6ff99');
    rect(0.975, 0.99, -0.85, -0.45, 3, '#d01c1caa');
    rect(0.975, 0.99, 0.45, 0.85, 3, '#d01c1caa');
    // windscreen and rear window
    cv.quad([[X(0.285), Y(-0.70)], [X(0.385), Y(-0.82)], [X(0.385), Y(0.82)], [X(0.285), Y(0.70)]], C.windshield);
    cv.line(X(0.30), Y(-0.55), X(0.36), Y(-0.15), 3, C.shine);
    cv.quad([[X(0.805), Y(-0.80)], [X(0.875), Y(-0.70)], [X(0.875), Y(0.70)], [X(0.805), Y(0.80)]], C.windshield);
    // roof skin and rails
    rect(0.385, 0.805, -0.84, 0.84, 6, '#30353c');
    cv.line(X(0.39), Y(-0.86), X(0.80), Y(-0.86), 4, '#9aa3ad');
    cv.line(X(0.39), Y(0.86), X(0.80), Y(0.86), 4, '#9aa3ad');

    // --- the panoramic roof: opening u 0.405 .. 0.785, s -0.64 .. 0.64 ---
    const U0 = 0.405, UM = 0.595, U1 = 0.785, S = 0.64;
    // the cabin under it: seats seen from above
    rect(U0, U1, -S, S, 4, C.cabin);
    const seat = (u0, u1, s0, s1) => { rect(u0, u1, s0, s1, 10, C.seatEdge); rect(u0 + 0.004, u1 - 0.004, s0 + 0.03, s1 - 0.03, 8, C.seat); };
    seat(0.445, 0.545, -0.56, -0.12);
    seat(0.445, 0.545, 0.12, 0.56);
    seat(0.625, 0.715, -0.58, 0.58);
    cv.line(X(0.66), Y(-0.2), X(0.66), Y(0.2), 3, '#00000055');

    // the blind: rolls up toward the rear, so it uncovers from the front edge back
    const b = v.blind === null || v.blind === undefined ? 0 : v.blind;
    const bStart = U0 + b * (U1 - U0);
    if (bStart < U1 - 0.002) {
        rect(bStart, U1, -S, S, 3, C.blind);
        for (let u = bStart + 0.012; u < U1; u += 0.018) cv.line(X(u), Y(-S + 0.02), X(u), Y(S - 0.02), 1, C.blindLine);
        cv.line(X(bStart), Y(-S), X(bStart), Y(S), 4, '#8d8170');           // the blind's front bow
    }

    // the fixed rear glass
    rect(UM + 0.005, U1, -S, S, 4, C.glass);
    cv.line(X(UM + 0.03), Y(-0.45), X(UM + 0.08), Y(0.1), 3, C.shine);
    // the sliding front glass: slides back over the rear glass as it opens
    const g = v.glass === null || v.glass === undefined ? 0 : v.glass;
    const shift = g * (UM - U0 - 0.01);
    const gu0 = U0 + shift, gu1 = UM + shift;
    cv.roundRect(X(gu0) + 3, Y(-S) + 5, X(gu1) - X(gu0), Y(S) - Y(-S), 6, '#00000066');   // its shadow
    rect(gu0, gu1, -S, S, 6, C.glass);
    cv.strokeRoundRect(X(gu0), Y(-S), X(gu1) - X(gu0), Y(S) - Y(-S), 6, v.tilt ? 3 : 1.5, v.tilt ? C.open : C.glassEdge);
    cv.line(X(gu0 + 0.025), Y(-0.48), X(gu0 + 0.075), Y(0.12), 3, C.shine);
    cv.line(X(gu0 + 0.05), Y(-0.5), X(gu0 + 0.09), Y(-0.05), 2, C.shine);
    // the frame around the opening
    cv.strokeRoundRect(X(U0) - 3, Y(-S) - 3, X(U1) - X(U0) + 6, Y(S) - Y(-S) + 6, 7, 2, C.frame);
    // the open gap: a green edge where the glass has left the opening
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
    G.frame(cv, t, ['Trapa'], 0, [live ? { text: 'LIVE', color: t.go || '#2fd27a' } : { text: 'SIM', color: t.warn || '#d29922' }]);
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
    const note = v.note || (live ? 'Stare citita din masina. Butoanele nu trimit inca nimic.' : 'Simulare: nimic nu e trimis la masina.');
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
