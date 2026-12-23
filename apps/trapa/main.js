'use strict';
/**
 * Trapa - the panoramic roof of a BMW X5 G05 on the iDrive 7 screen: the car from above, the sliding glass and the
 * roller blind, and two buttons (Trapa, Perdea).
 *
 * Version 0.3 sends NOTHING that changes the car:
 *   - "Mod: Simulare" (default): the buttons move a model of the roof with the car's own rules (roof.js).
 *   - "Mod: Stare reala": the picture follows the roof module's own status (FZD 0x56: 22 D196 glass, 22 D1BA
 *     blind, 22 D192 roof switch; decoded in fzd.js), read twice a second while the screen shows, through
 *     kit/readonly-diag.js, which refuses anything but reads before it reaches the car. The buttons only say that
 *     control is not active yet: it comes once a car has confirmed this status layout.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Canvas } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { Roof } = require('./roof');
const F = require('./fzd');
const V = require('./view');

const FZD = 0x56;
const hex = (b) => (b || []).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join(' ');

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const roof = new Roof();
        const cut = (x, n) => (x.length > n ? x.slice(0, n - 2) + '..' : x);
        // what the roof module says: filled by the poll below (car mode only)
        const car = { glass: null, blind: null, sw: null, f150: 'se citeste...', err: '' };
        const hexLines = (txt, tag) => {
            const b = txt.split(' '), out = [];
            for (let i = 0; i < b.length; i += 14) out.push((i ? '      ' : tag + ': ') + b.slice(i, i + 14).join(' '));
            return out;
        };
        const diagLines = () => {
            const out = ['CITIT DIN MODULUL DE PLAFON (FZD2)'];
            out.push(cut('Trapa: ' + F.line(car.glass), 54));
            out.push(cut('Perdea: ' + F.line(car.blind), 54));
            out.push('Buton plafon: ' + (car.sw || '-'));
            if (car.glass && !car.glass.ok && car.glass.raw) hexLines(car.glass.raw, 'D196').forEach((l) => out.push(l));
            if (car.blind && !car.blind.ok && car.blind.raw) hexLines(car.blind.raw, 'D1BA').forEach((l) => out.push(l));
            out.push(cut('F150: ' + car.f150, 54));
            if (car.err) out.push(cut(car.err, 54));
            return out.slice(0, 11);
        };
        let noteWarn = false, noteUntil = 0;
        let loop = null;
        const repaint = () => (loop && loop.kick ? loop.kick() : render());
        const mode = () => (settings.get('mode') === 'car' ? 'car' : 'sim');

        const say = (text, warn) => { roof.note = text; noteWarn = !!warn; noteUntil = Date.now() + 6000; };
        const press = (part) => () => {
            if (mode() === 'car') {
                say('Butoanele nu comanda inca trapa: aceasta versiune doar citeste.', true);
                log.info('trapa: ' + part + ' pressed in car mode: nothing sent');
            } else {
                const n = roof.press(part);
                noteWarn = /^Inchide intai/.test(n); noteUntil = Date.now() + 8000;
                log.info('trapa: sim ' + part + ': ' + n);
            }
            repaint();
            return null;
        };
        const act = { glass: press('glass'), blind: press('blind') };

        const carView = () => {
            const g = car.glass && car.glass.ok ? car.glass : null, b = car.blind && car.blind.ok ? car.blind : null;
            const dir = (d) => (d && d.moving ? (d.moving === 'close' ? 0 : 1) : null);
            return {
                source: 'car', glass: g ? g.open : null, blind: b ? b.open : null, tilt: !!(g && g.tilt),
                moving: { glass: !!(g && g.moving), blind: !!(b && b.moving) }, glassTo: dir(g), blindTo: dir(b),
                note: roof.note || (g || b ? 'Stare reala din modulul de plafon. Butoanele nu trimit inca nimic.' : 'Se citeste modulul de plafon...'),
            };
        };

        const render = async () => {
            roof.tick();
            if (noteUntil && Date.now() > noteUntil && !(roof.moving('glass') || roof.moving('blind'))) { roof.note = ''; noteWarn = false; noteUntil = 0; }
            const v = mode() === 'car' ? carView() : roof.view();
            v.source = mode();
            v.noteWarn = noteWarn;
            if (mode() === 'car') v.diag = diagLines();
            const t = ctx.theme();
            const cv = ctx.canvas(V.W, V.H) || new Canvas(V.W, V.H);
            V.draw(cv, G, t, v, act);
            await ui.image('MAIN_GFX', cv);
        };

        loop = ctx.loop('MAIN', 30, render);
        ['BTN_GLASS', 'BTN_BLIND'].forEach((b) => ctx.hideButton && ctx.hideButton(b));
        ui.onClick('BTN_GLASS', act.glass);
        ui.onClick('BTN_BLIND', act.blind);
        settings.onChange(() => { roof.note = ''; noteUntil = 0; repaint(); });

        // ---- READ ONLY: the roof module's own status (fzd.js), asked twice a second while the screen shows ----
        const link = new ReadOnlyDiag(ctx.signals, log);
        let linkUp = false, busy = false, lastRaw = '', identDone = false;
        const visible = () => (typeof ui.isVisible === 'function' ? ui.isVisible('MAIN') : true);
        const poll = async () => {
            if (!linkUp || busy || mode() !== 'car' || !visible()) return;
            busy = true;
            try {
                if (!identDone) {
                    link.wake(FZD);
                    const r = await link.read(FZD, 0xF150, 3000);
                    car.f150 = r ? hex(r) : 'niciun raspuns';
                    if (r && r[0] === 0x62) identDone = true;
                    log.info('trapa: FZD 22 F150 -> ' + car.f150);
                }
                car.glass = F.decode(await link.read(FZD, F.DID.glass, 1500), F.DID.glass);
                car.blind = F.decode(await link.read(FZD, F.DID.blind, 1500), F.DID.blind);
                car.sw = F.decodeSwitch(await link.read(FZD, F.DID.switch, 1500));
                car.err = '';
                const raw = car.glass.raw + ' | ' + car.blind.raw + ' | ' + car.sw;
                if (raw !== lastRaw) { lastRaw = raw; log.info('trapa: D196 ' + car.glass.raw + ' / D1BA ' + car.blind.raw + ' / switch ' + car.sw); }
            } catch (e) {
                car.err = 'Eroare: ' + ((e && e.message) || e);
                log.warn('trapa: poll ' + car.err);
            } finally { busy = false; }
            repaint();
        };
        try {
            await link.init();
            linkUp = true;
            setInterval(() => { poll(); }, 500);
        } catch (e) {
            car.err = 'Legatura de diagnoza indisponibila';
            log.warn('trapa: diagnostic link: ' + ((e && e.message) || e));
        }

        await render();
        log.info('trapa ready (mode ' + mode() + ')');
    },
});
