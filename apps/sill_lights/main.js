'use strict';
/**
 * Door Lights (id sill_lights) - keeps the door sill lights and the door handle lights on, for a G05 X5 (BDC_G05) and other cars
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
const { LampHold, FN_BASE, isFn, hex } = require('./lamphold');
const ART = require('./art');

const W = 1600;
const PARKED_MS = 10000;          // locked and left this long: given back
const WATCH_MS = 60000;
const TEST_MS = 4000;
const GROUPS = [['sills', 'Door sills'], ['handles', 'Door handles']];
// BDC_G05's first outputs (strobe.js): the front lights, never what this app is for
const KNOWN = { 1: 'AL_L', 2: 'AL_R', 3: 'TFL_L', 4: 'TFL_R', 5: 'SML_L', 6: 'SML_R', 7: 'FL_L', 8: 'FL_R' };

const nameOf = (n) => (isFn(n) ? 'Function ' + hex([n - FN_BASE]) : 'Output ' + n);
const shortOf = (n) => (isFn(n) ? 'F' + hex([n - FN_BASE]) : String(n));
/** text in lines of at most max characters, broken at spaces */
const wrap = (text, max) => String(text).split(' ').reduce((ls, w) => {
    const last = ls[ls.length - 1];
    if (last && (last + ' ' + w).length <= max) ls[ls.length - 1] = last + ' ' + w; else ls.push(w);
    return ls;
}, []);
const listOf = (v) => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n > 0) : []);

async function background(bg) {
    const { settings, signals, log } = bg;
    const diag = await new Diag(signals, log).init();
    diag.quiet = true; diag.busyLog = false;
    const learned = () => Object.assign({}, settings.get('learned') || {});
    const save = (patch) => settings.set('learned', Object.assign(learned(), patch), 'app');
    const car = { state: undefined, parkedSince: 0, speed: null, reverse: false, reverseLeft: 0 };
    let panicked = false, finding = false, hold = null;

    // "When the car is switched off: switch them off": the switches go off when the car is locked and left, and at
    // the head unit's start (the car woken up: it may have slept before the app saw it locked)
    const switchOff = (why) => {
        if (settings.get('stayOn') !== 'off') return;
        GROUPS.forEach(([k]) => {
            if (settings.get(k) === true) { settings.set(k, false, 'app'); log.info('sill lights: ' + k + ' switched off (' + why + ')'); }
        });
    };
    switchOff('head unit start');
    watchCondition(signals, log, (n) => {
        car.state = n;
        if (isParked(n)) { if (!car.parkedSince) car.parkedSince = Date.now(); switchOff('car locked and left'); } else car.parkedSince = 0;
        log.info('sill lights: car state ' + n + (isParked(n) ? ' (locked and left)' : ''));
        if (hold) hold.kick();
    });
    Promise.resolve().then(() => signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
        statusCarSpeed2: (v) => {
            const k = v && v.speedVehicleCentreOfGravity;
            if (typeof k === 'number' && k !== 65535) car.speed = k * 0.015625;
        },
    }, log, { pollMs: 2000 })).catch((e) => log.warn('sill lights: speed: ' + (e && e.message || e)));

    // Lights on in reverse: the selector from the gearbox (stage R) or the selection (R); both, the car sends one
    // still lit this long after R is left (setting; no flicker through R-N-R), ended early above AFTER_MAX_KMH
    const afterMs = () => 1000 * (Number(settings.get('reverseAfter')) || 2);
    const AFTER_MAX_KMH = 15;
    const isR = (x) => x === 'R' || x === 2;
    const setReverse = (r, from) => {
        if (r === car.reverse) return;
        car.reverse = r;
        if (!r) car.reverseLeft = Date.now();
        log.info('sill lights: reverse ' + (r ? 'in' : 'out') + ' (' + from + ')');
        if (hold) hold.kick();
    };
    Promise.resolve().then(() => signals.watch('de.bmw.infrastructure.VehicleInformation', '1', {
        statusGearboxDrive: (v) => { const st = v && v.statusActualStageDrive; if (st !== undefined && st !== null) setReverse(isR(st), 'gearbox'); },
        DataPowerTrain2: (v) => { const x = v && v.statusGearSelectionDrive; if (x !== undefined && x !== null && x !== '') setReverse(isR(x), 'selection'); },
    }, log)).catch((e) => log.warn('sill lights: gear: ' + (e && e.message || e)));
    // the low beam: from the car's light signal (LampExterior2, a low beam field) when it sends one, else from the body
    // controller's own outputs AL_L / AL_R (1, 2: low beam, as strobe.js names them), read every 2 s while needed
    const beam = { signal: null, field: null, seen: false };
    const onOff = (x) => (typeof x === 'string' ? (/OFF|AUS|NICHT/i.test(x) ? false : /ON|EIN/i.test(x) ? true : null) : x === true ? true : x === false ? false : null);
    Promise.resolve().then(() => signals.watch('de.bmw.body.Light', '1', {
        LampExterior2: (v) => {
            if (!v || typeof v !== 'object') return;
            if (!beam.seen) { beam.seen = true; log.info('sill lights: LampExterior2 ' + JSON.stringify(v)); }
            const k = Object.keys(v).find((x) => /low.?beam|lowb|dipped|abblend/i.test(x));
            if (k) { const b = onOff(v[k]); if (b !== null) { beam.signal = b; beam.field = k; } }
        },
    }, log)).catch((e) => log.warn('sill lights: light signal: ' + (e && e.message || e)));
    const lowBeam = () => {
        if (beam.signal !== null) return { on: beam.signal, from: 'light signal (' + beam.field + ')' };
        const st = hold && hold.status;
        if (st && st.length > 2 && hold && Date.now() - hold.statusAt < 6000) return { on: !!(st[1] || st[2]), from: 'body controller outputs 1, 2' };
        return { on: null, from: 'not known yet' };
    };
    const beamOk = () => { if (settings.get('reverseLowBeam') !== true) return true; const b = lowBeam(); return b.on !== false; };
    const reversing = () => {
        if (settings.get('reverse') !== true || !beamOk()) return false;
        if (car.reverse) return true;
        if (!car.reverseLeft || Date.now() - car.reverseLeft >= afterMs()) return false;
        return !(car.speed !== null && car.speed > AFTER_MAX_KMH);
    };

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
        const L = learned();
        let out = [];
        // in reverse (setting): the sills' carpet and the handles, whatever the switches say
        if (!panicked && !finding && reversing()) {
            GROUPS.forEach(([k]) => { out = out.concat(listOf(L[k])); });
            return out;
        }
        if (pause()) return [];
        GROUPS.forEach(([k]) => { if (settings.get(k) === true) out = out.concat(listOf(L[k])); });
        return out;
    };
    hold = new LampHold({ diag, log, want, store: { load: learned, save },
        // the low beam from the body controller's outputs, while it is needed and the light signal has none
        watchStatus: () => settings.get('reverse') === true && settings.get('reverseLowBeam') === true && beam.signal === null
            && !(car.parkedSince && Date.now() - car.parkedSince >= PARKED_MS) });
    hold.on('bad', (n, why) => log.warn('sill lights: output ' + n + ' refused for good (' + why + ')'));
    hold.start();
    settings.onChange(() => hold.kick());
    if (bg.onPanic) bg.onPanic((on) => { panicked = on; hold.kick(); });
    return { hold, car, learned, save, pause, reversing, lowBeam, setFinding: (on) => { finding = on; hold.kick(); } };
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings, log } = ctx;
        // the settings' top line: "Version x.y.z · BG"
        if (ctx.spec && ctx.spec.version && !/·/.test(ctx.spec.version)) ctx.spec.version = ctx.spec.version + ' · BG';
        const B = ctx.background || await background(ctx);
        const { hold, learned, save, pause } = B;
        // one screen, two tabs (the kit's renderer draws one screen per app: tabs, not a second state)
        const TABS = ['Lights', 'Find lights'];
        let page = 0;
        const find = { list: [], sel: 0, watching: false, left: 0, seenNow: [], testing: null, result: '', outputs: 0, scanning: null, fnLit: {} };

        const groupOf = (n) => { const L = learned(); return GROUPS.map(([k]) => k).find((k) => listOf(L[k]).indexOf(n) >= 0) || null; };
        // what the arrows step through: what is assigned now first (so it can always be changed or removed, also
        // after a restart), then what Watch / Try functions found, else every output
        const candidates = () => {
            const L = learned(), mine = [];
            GROUPS.forEach(([k]) => listOf(L[k]).forEach((n) => { if (mine.indexOf(n) < 0) mine.push(n); }));
            let rest = find.list;
            if (!rest.length) { rest = []; for (let i = 1; i <= (find.outputs || 64); i++) rest.push(i); }
            return mine.concat(rest.filter((n) => mine.indexOf(n) < 0));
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
                if (find.watching || find.testing || find.scanning) return;
                if (page !== 1) go(1);
                const n = current();
                find.testing = n; find.result = '';
                if (isFn(n)) {
                    const r = await hold.testFunction(n - FN_BASE, TEST_MS);
                    find.testing = null;
                    find.result = r.ok ? nameOf(n) + ' was on for 4 s. Which light was it?' : nameOf(n) + ' refused: ' + r.why;
                    return;
                }
                const r = await hold.test(n, TEST_MS);
                find.testing = null;
                find.result = r.ok ? 'Output ' + n + ' on for 4 s via ' + r.req + ' (status: ' + r.lit.join(', ') + ' on). Which light?'
                    : 'Output ' + n + ': ' + r.why + (/every form/.test(r.why) ? '. Try functions.' : '');
            },
            scan: async () => {
                if (find.watching || find.testing || find.scanning) return;
                const n = current();
                if (isFn(n)) return;
                if (B.car.speed !== null && B.car.speed > 1) { find.result = 'Only while standing: the car\'s lights flash during the scan.'; return; }
                find.scanning = { n, fn: 0 }; find.result = '';
                const r = await hold.scanFunctions(n, (p) => { find.scanning = { n, fn: p.fn }; });
                find.scanning = null;
                if (!r.ok) { find.result = r.why; return; }
                // only functions that light nothing but door lights: the outputs Watch saw switch on with the doors
                // (else output n alone). Others light it too, but with hazards / headlights / tail lights: left out.
                const doorOuts = find.list.filter((x) => !isFn(x));
                const allowed = new Set(doorOuts.length ? doorOuts : [n]);
                const clean = r.found.filter((x) => x.lit.every((o) => allowed.has(o)));
                const dirty = r.found.length - clean.length;
                r.found.forEach((x) => { find.fnLit[FN_BASE + x.fn] = x.lit; });
                log.info('sill lights: functions lighting ' + n + ': ' + r.found.map((x) => hex([x.fn]) + ' (' + x.lit.join(',') + ')').join(' ') + '; door lights only: ' + (clean.map((x) => hex([x.fn])).join(', ') || 'none'));
                if (!clean.length) { find.result = 'Only functions that also light other lamps (hazards, headlights) light output ' + n + ': none taken.'; return; }
                const fs = clean.map((x) => FN_BASE + x.fn);
                fs.forEach((f) => { if (find.list.indexOf(f) < 0) find.list.push(f); });
                find.sel = candidates().indexOf(fs[0]);
                find.result = (fs.length > 1 ? 'Functions ' + clean.map((x) => hex([x.fn])).join(', ') + ' light' : nameOf(fs[0]) + ' lights') + ' output ' + n
                    + (dirty ? '. ' + dirty + ' more also light other lamps: left out.' : '.');
            },
            assign: () => {
                const n = current(), g = groupOf(n), L = learned();
                const next = g === null ? 'sills' : g === 'sills' ? 'handles' : null;
                const patch = {};
                GROUPS.forEach(([k]) => { patch[k] = listOf(L[k]).filter((x) => x !== n); });
                if (next) patch[next] = patch[next].concat([n]).sort((a, b) => a - b);
                save(patch);
                // keep it reachable (and selected) once it is no longer assigned
                if (find.list.indexOf(n) < 0) find.list.unshift(n);
                find.sel = candidates().indexOf(n);
                log.info('sill lights: output ' + n + ' -> ' + (next || 'neither'));
            },
        };
        // in Settings (where the kit draws them): what lights each, and the note on diagnostic tools
        if (ctx.settingsRow) {
            GROUPS.forEach(([k, label]) => ctx.settingsRow({ label: label + ': lit by', value: () => listOf(learned()[k]).map(nameOf).join(', ') || 'not found yet', color: '#aab2bd' }));
            ctx.settingsRow({ label: 'Diagnostic or coding tool', value: 'Switch the lights off first', color: '#aab2bd' });
            ctx.settingsRow({ label: 'Low beam now', value: () => { const b = B.lowBeam(); return (b.on === null ? '?' : b.on ? 'on' : 'off') + ' (' + b.from + ')'; }, color: '#aab2bd' });
        }
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ctx.onTab((i) => { if (i >= 0 && i < TABS.length) go(i); });
        ui.onClick('BTN_SILLS', acts.sills);
        ui.onClick('BTN_HANDLES', acts.handles);
        ui.onClick('BTN_WATCH', acts.watch);
        ui.onClick('BTN_PREV', acts.prev);
        ui.onClick('BTN_NEXT', acts.next);
        ui.onClick('BTN_TEST', acts.test);
        ui.onClick('BTN_ASSIGN', acts.assign);
        ui.onClick('BTN_SCAN', acts.scan);
        // where the kit runs the screen, the buttons are drawn on the page (G.button); the HMI bar keeps Next page and Settings
        ['BTN_SILLS', 'BTN_HANDLES', 'BTN_WATCH', 'BTN_PREV', 'BTN_NEXT', 'BTN_TEST', 'BTN_ASSIGN', 'BTN_SCAN'].forEach((b) => ctx.hideButton && ctx.hideButton(b));
        if (ui.onVisible) ui.onVisible((name, v) => { if (name === 'MAIN' && !v && page === 1 && !find.watching && !find.testing && !find.scanning) go(0); });

        const stateText = () => {
            const why = pause();
            if (hold.state === 'holding' && B.reversing && B.reversing()) return ['Reverse: lights on', 'ok'];
            if (hold.state === 'holding') return ['ON: held for ' + Math.round((Date.now() - hold.heldSince) / 1000) + ' s' + (hold.note ? '  ·  ' + hold.note : ''), 'ok'];
            if (hold.state === 'waiting') return [hold.note, 'warn'];
            if (hold.state === 'error') return [hold.note, 'crit'];
            if (why && why !== 'finding lights' && (settings.get('sills') || settings.get('handles'))) return ['Paused: ' + why, 'dim'];
            return ['Off: the car controls them', 'dim'];
        };

        // the car (art.js) with what is lit drawn lit, two big switches under it
        const drawLights = (cv, t) => {
            const L = learned(), view = {};
            const cards = GROUPS.map(([k, label]) => {
                const on = settings.get(k) === true, rev = !!(B.reversing && B.reversing()), outs = listOf(L[k]);
                const bad = outs.filter((n) => hold.bad.has(n)), held = outs.filter((n) => hold.held.has(n));
                const lit = (on || rev) && held.length > 0;
                view[k] = lit;
                return { k, label, on, rev, outs, bad, lit };
            });
            const anyLit = view.sills || view.handles;
            cv.card(40, 50, W - 80, 300, 20, [[0, '#161a22'], [1, '#0c0e12']]);
            cv.strokeRoundRect(40, 50, W - 80, 300, 20, 1, anyLit ? G.withAlpha(ART.WARM, 0.35) : '#ffffff1a');
            ART.photo(cv, G, { x: 60, y: 54, w: W - 120, h: 290 }, view);
            cards.forEach((c, i) => {
                const x = 40 + i * 770, w = 750;
                cv.text(c.label, x + 6, 386, 26, t.text, { font: 'bold' });
                const tw = cv.textWidth(c.label, 26, { font: 'bold' });
                if (!c.outs.length) cv.text('not found yet: Find lights tab', x + 6 + tw + 16, 385, 18, t.warn, { font: 'label' });
                const st = !c.on && !c.rev ? ['OFF', t.dim] : c.rev && c.lit && !c.on ? ['R', ART.WARM] : c.bad.length ? ['REFUSED', t.crit] : c.lit ? ['ON', ART.WARM] : ['WAITING', t.warn || ART.WARM];
                cv.text(st[0], x + w - 6, 386, 24, st[1], { align: 'right', font: 'bold' });
                if (c.lit) {
                    const dx = x + w - 18 - cv.textWidth(st[0], 24, { font: 'bold' });
                    G.halo(cv, dx - 6, 372, 12, 12, 6, ART.WARM, 0.8, 8);
                    cv.circle(dx, 378, 6, ART.WARM);
                }
                G.button(cv, t, x, 400, w, 96, c.on ? 'Switch off' : 'Switch on', acts[c.k],
                    c.on ? { primary: true, key: 'sl_' + c.k, busy: !c.outs.length } : { key: 'sl_' + c.k, busy: !c.outs.length });
            });
            const [s, c] = stateText();
            cv.text(s, W / 2, 516, 17, t[c] || t.dim, { align: 'center', font: 'label' });
        };

        const drawFind = (cv, t) => {
            G.panel(cv, t, 40, 60, 640, 445, 'How');
            const steps = ['1  Engine on, doors closed, lights dark.', '2  Watch 60 s, then open and close', '    a door, lock and unlock with the key.',
                '3  Pick an output with < and >,', '    Test 4 s and look at the car.', '4  Use for: sills, handles or neither.', '5  Back to Lights, switch them on.'];
            steps.forEach((l, i) => cv.text(l, 66, 140 + i * 48, 22, t.text, { font: 'label' }));
            const X = 700, PW = 860, cx = X + PW / 2;
            G.panel(cv, t, X, 60, PW, 445, find.list.length ? 'Outputs that switched on' : 'All outputs');
            const n = current(), g = groupOf(n), busy = find.watching || !!find.testing || !!find.scanning;
            if (find.watching) {
                cv.text('Watching... ' + Math.ceil(find.left / 1000) + ' s', cx, 160, 40, t.accent, { align: 'center', font: 'bold' });
                cv.text(find.seenNow.length ? 'Switched on: ' + find.seenNow.join(', ') : 'Nothing switched on yet', cx, 215, 24, t.text, { align: 'center', font: 'label' });
            } else {
                cv.text(nameOf(n) + (KNOWN[n] ? '  (' + KNOWN[n] + ')' : ''), cx, 160, 46, t.text, { align: 'center', font: 'bold' });
                cv.text((find.sel + 1) + ' of ' + candidates().length + (find.fnLit[n] ? '   ·   lights ' + find.fnLit[n].join(', ') : '') + '   ·   ' + (g === 'sills' ? 'Door sills' : g === 'handles' ? 'Door handles' : 'not used'),
                    cx, 200, 22, g ? t.ok || t.text : t.dim, { align: 'center', font: 'label' });
                if (find.scanning) cv.text('Trying light function ' + hex([find.scanning.fn]) + ' of 7F... lights may flash', cx, 245, 24, t.accent, { align: 'center', font: 'bold' });
                else if (find.testing) cv.text('Testing ' + nameOf(find.testing) + '... look at the car', cx, 245, 24, t.accent, { align: 'center', font: 'bold' });
                else if (find.result) wrap(find.result, 64).slice(0, 2).forEach((l, i) => cv.text(l, cx, 240 + i * 26, 20, t.dim, { align: 'center', font: 'label' }));
            }
            const by = 290, bh = 56;
            G.button(cv, t, X + 30, by, 230, bh, find.watching ? 'Watching' : 'Watch 60 s', acts.watch, { key: 'sl_watch', primary: !find.list.length, busy });
            G.button(cv, t, X + 280, by, 90, bh, '<', acts.prev, { key: 'sl_prev', busy: find.watching });
            G.button(cv, t, X + 390, by, 90, bh, '>', acts.next, { key: 'sl_next', busy: find.watching });
            G.button(cv, t, X + 500, by, 330, bh, 'Test 4 s', acts.test, { key: 'sl_test', primary: !!find.list.length, busy });
            G.button(cv, t, X + 30, by + 80, 520, bh, g === null ? 'Use for door sills' : g === 'sills' ? 'Use for handles instead' : 'Use for neither',
                acts.assign, { key: 'sl_assign', busy: find.watching || !!find.scanning });
            G.button(cv, t, X + 570, by + 80, 260, bh, find.scanning ? 'Scanning' : 'Try functions', acts.scan, { key: 'sl_scan', busy: busy || isFn(n) });
            const L = learned();
            cv.text('Sills: ' + (listOf(L.sills).map(shortOf).join(', ') || '-') + '      Handles: ' + (listOf(L.handles).map(shortOf).join(', ') || '-'), cx, 485, 22, t.text, { align: 'center', font: 'label' });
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
