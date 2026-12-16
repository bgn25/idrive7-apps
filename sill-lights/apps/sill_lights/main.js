'use strict';
/**
 * Sill Lights - keeps the door sill lights and the door handle lights on, for a G05 X5 (BDC_G05) and other cars
 * whose body controller drives them on its lamp outputs.
 *
 * Which outputs they are differs by car and equipment, so the app finds them on the car (FIND screen):
 *   Watch 60 s  reads the body controller's lamp status while you open a door, lock and unlock: every output that
 *               switches on is listed
 *   Test 4 s    switches the selected output on for 4 s: you see which light it is
 *   Use for...  assigns it: sills -> handles -> neither
 * Then MAIN: one switch for the sills, one for the handles. They stay on (lamphold.js renews them every second) until
 * switched off; while the car is locked and left (its own state, 10 s) they are given back to the car, and come back
 * when it is in use again. Settings: only ready to drive, a speed above which they are given back.
 *
 * It runs from the platform's start (app.json "autostart"): the lights are held with the app closed.
 * Stop all (any app's settings) gives them back at once.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Diag } = require('./kit/diag');
const { watchCondition, isParked } = require('./kit/condition');
const { LampHold } = require('./lamphold');

const W = 1600;
const PARKED_MS = 10000;          // locked and left this long: given back
const WATCH_MS = 60000;
const TEST_MS = 4000;
const GROUPS = [['sills', 'Door sills'], ['handles', 'Door handles']];
// BDC_G05's first outputs (strobe.js): the front lights, never what this app is for
const KNOWN = { 1: 'AL_L', 2: 'AL_R', 3: 'TFL_L', 4: 'TFL_R', 5: 'SML_L', 6: 'SML_R', 7: 'FL_L', 8: 'FL_R' };

const listOf = (v) => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n > 0) : []);

async function background(bg) {
    const { settings, signals, log } = bg;
    const diag = await new Diag(signals, log).init();
    diag.quiet = true; diag.busyLog = false;
    const learned = () => Object.assign({}, settings.get('learned') || {});
    const save = (patch) => settings.set('learned', Object.assign(learned(), patch), 'app');
    const car = { state: undefined, parkedSince: 0, speed: null };
    let panicked = false, finding = false, hold = null;

    watchCondition(signals, log, (n) => {
        car.state = n;
        if (isParked(n)) { if (!car.parkedSince) car.parkedSince = Date.now(); } else car.parkedSince = 0;
        log.info('sill lights: car state ' + n + (isParked(n) ? ' (locked and left)' : ''));
        if (hold) hold.kick();
    });
    Promise.resolve().then(() => signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
        statusCarSpeed2: (v) => {
            const k = v && v.speedVehicleCentreOfGravity;
            if (typeof k === 'number' && k !== 65535) car.speed = k * 0.015625;
        },
    }, log, { pollMs: 2000 })).catch((e) => log.warn('sill lights: speed: ' + (e && e.message || e)));

    /** Why nothing is held now (null: hold what is switched on). */
    const pause = () => {
        if (panicked) return 'Stop all';
        if (finding) return 'finding lights';
        if (car.parkedSince && Date.now() - car.parkedSince >= PARKED_MS) return 'car locked and left';
        if (settings.get('when') === 'ready' && !(car.state >= 8 && car.state <= 10)) return 'not ready to drive';
        const max = settings.get('maxSpeed');
        if (max && max !== 'off' && car.speed !== null && car.speed > Number(max)) return 'above ' + max + ' km/h';
        return null;
    };
    const want = () => {
        if (pause()) return [];
        const L = learned();
        let out = [];
        GROUPS.forEach(([k]) => { if (settings.get(k) === true) out = out.concat(listOf(L[k])); });
        return out;
    };
    hold = new LampHold({ diag, log, want, store: { load: learned, save } });
    hold.on('bad', (n, why) => log.warn('sill lights: output ' + n + ' refused for good (' + why + ')'));
    hold.start();
    settings.onChange(() => hold.kick());
    if (bg.onPanic) bg.onPanic((on) => { panicked = on; hold.kick(); });
    return { hold, car, learned, save, pause, setFinding: (on) => { finding = on; hold.kick(); } };
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const B = ctx.background || await background(ctx);
        const { hold, learned, save, pause } = B;
        const find = { list: [], sel: 0, watching: false, left: 0, seenNow: [], testing: null, result: '', outputs: 0 };

        const groupOf = (n) => { const L = learned(); return GROUPS.map(([k]) => k).find((k) => listOf(L[k]).indexOf(n) >= 0) || null; };
        const candidates = () => {
            if (find.list.length) return find.list;
            const all = [];
            for (let i = 1; i <= (find.outputs || 64); i++) all.push(i);
            return all;
        };
        const current = () => { const c = candidates(); return c[Math.max(0, Math.min(c.length - 1, find.sel))]; };

        ui.onClick('BTN_SILLS', () => settings.set('sills', settings.get('sills') !== true, 'user'));
        ui.onClick('BTN_HANDLES', () => settings.set('handles', settings.get('handles') !== true, 'user'));
        ui.onClick('BTN_FIND', () => { B.setFinding(true); return ui.open('FIND'); });
        ui.onClick('BTN_DONE', () => { B.setFinding(false); return ui.open('MAIN'); });
        ui.onVisible((name, v) => { if (name === 'FIND' && !v && !find.watching && !find.testing) B.setFinding(false); });

        ui.onClick('BTN_WATCH', async () => {
            if (find.watching || find.testing) return;
            find.watching = true; find.result = ''; find.seenNow = [];
            const r = await hold.watch(WATCH_MS, (p) => { find.left = p.left; find.seenNow = p.seen; find.outputs = p.now.length - 1; });
            find.watching = false;
            if (!r.ok) { find.result = r.why; return; }
            find.outputs = r.outputs || find.outputs;
            find.list = r.seen.map((x) => x.n);
            find.sel = 0;
            find.result = find.list.length ? find.list.length + ' output(s) switched on. Test each one.'
                : 'Nothing switched on. Try again, or step through every output with Next.';
        });
        ui.onClick('BTN_PREV', () => { const c = candidates(); find.sel = (find.sel - 1 + c.length) % c.length; find.result = ''; });
        ui.onClick('BTN_NEXT', () => { const c = candidates(); find.sel = (find.sel + 1) % c.length; find.result = ''; });
        ui.onClick('BTN_TEST', async () => {
            if (find.watching || find.testing) return;
            const n = current();
            find.testing = n; find.result = '';
            const r = await hold.test(n, TEST_MS);
            find.testing = null;
            find.result = r.ok ? 'Output ' + n + ' was on for 4 s' + (r.lit.length ? ' (status: ' + r.lit.join(', ') + ' on).' : '.') + ' Which light was it?'
                : 'Output ' + n + ' refused: ' + r.why;
        });
        ui.onClick('BTN_ASSIGN', () => {
            const n = current(), g = groupOf(n), L = learned();
            const next = g === null ? 'sills' : g === 'sills' ? 'handles' : null;
            const patch = {};
            GROUPS.forEach(([k]) => { patch[k] = listOf(L[k]).filter((x) => x !== n); });
            if (next) patch[next] = patch[next].concat([n]).sort((a, b) => a - b);
            save(patch);
            log.info('sill lights: output ' + n + ' -> ' + (next || 'neither'));
        });

        const stateText = () => {
            const why = pause();
            if (hold.state === 'holding') return ['ON: held for ' + Math.round((Date.now() - hold.heldSince) / 1000) + ' s', 'ok'];
            if (hold.state === 'waiting') return [hold.note, 'warn'];
            if (hold.state === 'error') return [hold.note, 'crit'];
            if (why && (settings.get('sills') || settings.get('handles'))) return ['Paused: ' + why, 'dim'];
            return ['Off: the car controls them', 'dim'];
        };

        ctx.loop('MAIN', 4, () => {
            const t = ctx.theme(), L = learned();
            const cv = ctx.canvas(W, 520).clear(t.bg);
            G.frame(cv, t, ['Sill Lights'], 0);
            GROUPS.forEach(([k, label], i) => {
                const x = 40 + i * 770, y = 70, w = 750, h = 300;
                G.panel(cv, t, x, y, w, h, label);
                const on = settings.get(k) === true, outs = listOf(L[k]);
                G.pill(cv, t, x + w / 2 - 120, y + 90, 240, 70, on ? 'ON' : 'OFF', { color: on ? 'ok' : 'dim', size: 36, filled: on ? 0.3 : 0.12 });
                const held = outs.filter((n) => hold.held.has(n));
                const bad = outs.filter((n) => hold.bad.has(n));
                cv.text(outs.length ? 'Output' + (outs.length > 1 ? 's ' : ' ') + outs.join(', ') : 'Not found yet: use Find lights',
                    x + w / 2, y + 210, 26, outs.length ? t.text : t.warn, { align: 'center', font: 'label' });
                if (on && outs.length) cv.text(bad.length ? 'Refused: ' + bad.map((n) => n + ' (' + hold.bad.get(n) + ')').join(', ') : held.length + ' of ' + outs.length + ' held',
                    x + w / 2, y + 255, 22, bad.length ? t.crit : t.dim, { align: 'center', font: 'label' });
            });
            const [s, c] = stateText();
            cv.text(s, W / 2, 425, 28, t[c] || t.text, { align: 'center', font: 'bold' });
            cv.text('Lights held through diagnostics: switch off before using a diagnostic or coding tool.', W / 2, 475, 20, t.dim, { align: 'center', font: 'label' });
            return ui.image('MAIN_GFX', cv);
        });

        ctx.loop('FIND', 4, () => {
            const t = ctx.theme();
            const cv = ctx.canvas(W, 520).clear(t.bg);
            G.frame(cv, t, ['Find lights'], 0);
            G.panel(cv, t, 40, 60, 700, 440, 'How');
            const steps = ['1  Engine on, all doors closed, lights dark.', '2  Watch 60 s, then open and close a door,',
                '    lock and unlock with the key.', '3  Pick an output (Previous / Next),', '    Test 4 s and look at the car.',
                '4  Use for... : sills, handles or neither.', '5  Done, and switch them on.'];
            steps.forEach((l, i) => cv.text(l, 70, 142 + i * 46, 24, t.text, { font: 'label' }));
            G.panel(cv, t, 770, 60, 790, 440, find.list.length ? 'Outputs that switched on' : 'All outputs');
            const n = current(), g = groupOf(n);
            if (find.watching) {
                cv.text('Watching... ' + Math.ceil(find.left / 1000) + ' s', 1165, 170, 40, t.accent, { align: 'center', font: 'bold' });
                cv.text(find.seenNow.length ? 'Switched on: ' + find.seenNow.join(', ') : 'Nothing switched on yet', 1165, 230, 26, t.text, { align: 'center', font: 'label' });
            } else {
                cv.text('Output ' + n + (KNOWN[n] ? '  (' + KNOWN[n] + ')' : ''), 1165, 170, 52, t.text, { align: 'center', font: 'bold' });
                cv.text((find.sel + 1) + ' of ' + candidates().length, 1165, 215, 22, t.dim, { align: 'center', font: 'label' });
                G.pill(cv, t, 1165 - 150, 240, 300, 52, g === 'sills' ? 'Door sills' : g === 'handles' ? 'Door handles' : 'Not used', { color: g ? 'ok' : 'dim', size: 24 });
                if (find.testing) cv.text('Testing output ' + find.testing + '... look at the car', 1165, 350, 26, t.accent, { align: 'center', font: 'bold' });
            }
            if (find.result) cv.text(find.result, 1165, 410, 22, t.dim, { align: 'center', font: 'label' });
            const L = learned();
            cv.text('Sills: ' + (listOf(L.sills).join(', ') || '-') + '     Handles: ' + (listOf(L.handles).join(', ') || '-'), 1165, 470, 22, t.text, { align: 'center', font: 'label' });
            return ui.image('FIND_GFX', cv);
        });
    },
});
