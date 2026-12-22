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
        // one screen, two tabs (the kit's renderer draws one screen per app: tabs, not a second state)
        const TABS = ['Lights', 'Find lights'];
        let page = 0;
        const find = { list: [], sel: 0, watching: false, left: 0, seenNow: [], testing: null, result: '', outputs: 0 };

        const groupOf = (n) => { const L = learned(); return GROUPS.map(([k]) => k).find((k) => listOf(L[k]).indexOf(n) >= 0) || null; };
        const candidates = () => {
            if (find.list.length) return find.list;
            const all = [];
            for (let i = 1; i <= (find.outputs || 64); i++) all.push(i);
            return all;
        };
        const current = () => { const c = candidates(); return c[Math.max(0, Math.min(c.length - 1, find.sel))]; };

        // holding pauses while the Find lights tab is open (the transport is the finder's)
        const go = (i) => { page = ((i % TABS.length) + TABS.length) % TABS.length; B.setFinding(page === 1); };
        const acts = {
            sills: () => settings.set('sills', settings.get('sills') !== true, 'user'),
            handles: () => settings.set('handles', settings.get('handles') !== true, 'user'),
            watch: async () => {
                if (find.watching || find.testing) return;
                if (page !== 1) go(1);
                find.watching = true; find.result = ''; find.seenNow = [];
                const r = await hold.watch(WATCH_MS, (p) => { find.left = p.left; find.seenNow = p.seen; find.outputs = p.now.length - 1; });
                find.watching = false;
                if (!r.ok) { find.result = r.why; return; }
                find.outputs = r.outputs || find.outputs;
                find.list = r.seen.map((x) => x.n);
                find.sel = 0;
                find.result = find.list.length ? find.list.length + ' output(s) switched on. Test each one.'
                    : 'Nothing switched on. Try again, or step through every output.';
            },
            prev: () => { const c = candidates(); find.sel = (find.sel - 1 + c.length) % c.length; find.result = ''; },
            next: () => { const c = candidates(); find.sel = (find.sel + 1) % c.length; find.result = ''; },
            test: async () => {
                if (find.watching || find.testing) return;
                if (page !== 1) go(1);
                const n = current();
                find.testing = n; find.result = '';
                const r = await hold.test(n, TEST_MS);
                find.testing = null;
                find.result = r.ok ? 'Output ' + n + ' was on for 4 s' + (r.lit.length ? ' (status: ' + r.lit.join(', ') + ' on).' : '.') + ' Which light was it?'
                    : 'Output ' + n + ' refused: ' + r.why;
            },
            assign: () => {
                const n = current(), g = groupOf(n), L = learned();
                const next = g === null ? 'sills' : g === 'sills' ? 'handles' : null;
                const patch = {};
                GROUPS.forEach(([k]) => { patch[k] = listOf(L[k]).filter((x) => x !== n); });
                if (next) patch[next] = patch[next].concat([n]).sort((a, b) => a - b);
                save(patch);
                log.info('sill lights: output ' + n + ' -> ' + (next || 'neither'));
            },
        };
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ctx.onTab((i) => { if (i >= 0 && i < TABS.length) go(i); });
        ui.onClick('BTN_SILLS', acts.sills);
        ui.onClick('BTN_HANDLES', acts.handles);
        ui.onClick('BTN_WATCH', acts.watch);
        ui.onClick('BTN_PREV', acts.prev);
        ui.onClick('BTN_NEXT', acts.next);
        ui.onClick('BTN_TEST', acts.test);
        ui.onClick('BTN_ASSIGN', acts.assign);
        // where the kit runs the screen, the buttons are drawn on the page (G.button); the HMI bar keeps Next page and Settings
        ['BTN_SILLS', 'BTN_HANDLES', 'BTN_WATCH', 'BTN_PREV', 'BTN_NEXT', 'BTN_TEST', 'BTN_ASSIGN'].forEach((b) => ctx.hideButton && ctx.hideButton(b));
        if (ui.onVisible) ui.onVisible((name, v) => { if (name === 'MAIN' && !v && page === 1 && !find.watching && !find.testing) go(0); });

        const stateText = () => {
            const why = pause();
            if (hold.state === 'holding') return ['ON: held for ' + Math.round((Date.now() - hold.heldSince) / 1000) + ' s', 'ok'];
            if (hold.state === 'waiting') return [hold.note, 'warn'];
            if (hold.state === 'error') return [hold.note, 'crit'];
            if (why && why !== 'finding lights' && (settings.get('sills') || settings.get('handles'))) return ['Paused: ' + why, 'dim'];
            return ['Off: the car controls them', 'dim'];
        };

        const drawLights = (cv, t) => {
            const L = learned();
            GROUPS.forEach(([k, label], i) => {
                const x = 40 + i * 770, y = 70, w = 750, h = 310;
                G.panel(cv, t, x, y, w, h, label);
                const on = settings.get(k) === true, outs = listOf(L[k]);
                G.pill(cv, t, x + w / 2 - 110, y + 70, 220, 60, on ? 'ON' : 'OFF', { color: on ? 'ok' : 'dim', size: 32, filled: on ? 0.3 : 0.12 });
                cv.text(outs.length ? 'Output' + (outs.length > 1 ? 's ' : ' ') + outs.join(', ') : 'Not found yet: open the Find lights tab',
                    x + w / 2, y + 170, 24, outs.length ? t.text : t.warn, { align: 'center', font: 'label' });
                const bad = outs.filter((n) => hold.bad.has(n)), held = outs.filter((n) => hold.held.has(n));
                if (on && outs.length) cv.text(bad.length ? 'Refused: ' + bad.map((n) => n + ' (' + hold.bad.get(n) + ')').join(', ') : held.length + ' of ' + outs.length + ' held',
                    x + w / 2, y + 205, 20, bad.length ? t.crit : t.dim, { align: 'center', font: 'label' });
                G.button(cv, t, x + w / 2 - 150, y + 230, 300, 56, on ? 'Switch off' : 'Switch on', acts[k], on ? { primary: true, key: 'sl_' + k } : { key: 'sl_' + k });
            });
            const [s, c] = stateText();
            cv.text(s, W / 2, 430, 26, t[c] || t.text, { align: 'center', font: 'bold' });
            cv.text('Lights held through diagnostics: switch off before using a diagnostic or coding tool.', W / 2, 475, 18, t.dim, { align: 'center', font: 'label' });
        };

        const drawFind = (cv, t) => {
            G.panel(cv, t, 40, 60, 640, 445, 'How');
            const steps = ['1  Engine on, doors closed, lights dark.', '2  Watch 60 s, then open and close', '    a door, lock and unlock with the key.',
                '3  Pick an output with < and >,', '    Test 4 s and look at the car.', '4  Use for: sills, handles or neither.', '5  Back to Lights, switch them on.'];
            steps.forEach((l, i) => cv.text(l, 66, 140 + i * 48, 22, t.text, { font: 'label' }));
            const X = 700, PW = 860, cx = X + PW / 2;
            G.panel(cv, t, X, 60, PW, 445, find.list.length ? 'Outputs that switched on' : 'All outputs');
            const n = current(), g = groupOf(n), busy = find.watching || !!find.testing;
            if (find.watching) {
                cv.text('Watching... ' + Math.ceil(find.left / 1000) + ' s', cx, 160, 40, t.accent, { align: 'center', font: 'bold' });
                cv.text(find.seenNow.length ? 'Switched on: ' + find.seenNow.join(', ') : 'Nothing switched on yet', cx, 215, 24, t.text, { align: 'center', font: 'label' });
            } else {
                cv.text('Output ' + n + (KNOWN[n] ? '  (' + KNOWN[n] + ')' : ''), cx, 160, 46, t.text, { align: 'center', font: 'bold' });
                cv.text((find.sel + 1) + ' of ' + candidates().length + '   ·   ' + (g === 'sills' ? 'Door sills' : g === 'handles' ? 'Door handles' : 'not used'),
                    cx, 200, 22, g ? t.ok || t.text : t.dim, { align: 'center', font: 'label' });
                if (find.testing) cv.text('Testing output ' + find.testing + '... look at the car', cx, 245, 24, t.accent, { align: 'center', font: 'bold' });
                else if (find.result) cv.text(find.result, cx, 245, 20, t.dim, { align: 'center', font: 'label' });
            }
            const by = 290, bh = 56;
            G.button(cv, t, X + 30, by, 230, bh, find.watching ? 'Watching' : 'Watch 60 s', acts.watch, { key: 'sl_watch', primary: !find.list.length, busy });
            G.button(cv, t, X + 280, by, 90, bh, '<', acts.prev, { key: 'sl_prev', busy: find.watching });
            G.button(cv, t, X + 390, by, 90, bh, '>', acts.next, { key: 'sl_next', busy: find.watching });
            G.button(cv, t, X + 500, by, 330, bh, 'Test 4 s', acts.test, { key: 'sl_test', primary: !!find.list.length, busy });
            G.button(cv, t, X + 30, by + 80, 800, bh, g === null ? 'Use for door sills' : g === 'sills' ? 'Use for door handles instead' : 'Use for neither',
                acts.assign, { key: 'sl_assign', busy: find.watching });
            const L = learned();
            cv.text('Sills: ' + (listOf(L.sills).join(', ') || '-') + '      Handles: ' + (listOf(L.handles).join(', ') || '-'), cx, 485, 22, t.text, { align: 'center', font: 'label' });
        };

        ctx.loop('MAIN', 4, () => {
            const t = ctx.theme();
            const cv = ctx.canvas(W, 520).clear(t.bg);
            G.frame(cv, t, TABS, page, [hold.state === 'holding' && { text: 'ON' }]);
            if (page === 0) drawLights(cv, t); else drawFind(cv, t);
            return ui.image('MAIN_GFX', cv);
        });
    },
});
