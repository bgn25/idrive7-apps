'use strict';
/**
 * Trapa - the panoramic roof of a BMW X5 G05 on the iDrive 7 screen: the car from above, the sliding glass and the
 * roller blind, and two buttons (Trapa, Perdea) that open, close and stop them as the roof switch does.
 *
 * Version 1 sends NOTHING that changes the car:
 *   - "Mod: Simulare" (default): the buttons move a model of the roof with the car's own rules (roof.js).
 *   - "Mod: Stare reala": the picture follows what the car reports on DoorsWindowsRoofMirrors
 *     (CentralLockingSystemAndPanelStatus); the buttons only say that control is not active yet.
 *   - Read-only, at start: the roof function centre (FZD, 0x56) is asked who it is (22 F150, its SGBD index),
 *     through kit/readonly-diag.js, which refuses anything but reads before it reaches the car. With the panel
 *     status fields, that goes in the log (data/trapa.log): what the next version needs to drive the real roof
 *     through the FZD's own logic (anti-pinch kept).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Canvas } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { Roof, panelFields } = require('./roof');
const V = require('./view');

const PANEL = 'de.bmw.body.DoorsWindowsRoofMirrors';
const FZD = 0x56;
const hex = (b) => (b || []).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join(' ');

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const roof = new Roof();
        let lastStruct = null, lastRoofKeys = '';
        let noteWarn = false, noteUntil = 0;
        let loop = null;
        const repaint = () => (loop && loop.kick ? loop.kick() : render());
        const mode = () => (settings.get('mode') === 'car' ? 'car' : 'sim');

        const say = (text, warn) => { roof.note = text; noteWarn = !!warn; noteUntil = Date.now() + 6000; };
        const press = (part) => () => {
            if (mode() === 'car') {
                say('Comanda pentru trapa nu e activa in aceasta versiune (doar citire).', true);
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

        const render = async () => {
            roof.tick();
            if (noteUntil && Date.now() > noteUntil && !(roof.moving('glass') || roof.moving('blind'))) { roof.note = ''; noteWarn = false; noteUntil = 0; }
            const v = mode() === 'car' && roof.car ? roof.view()
                : mode() === 'car' ? { source: 'car', glass: null, blind: null, tilt: false, moving: {}, note: roof.note || 'Masina nu a trimis inca starea trapei.' }
                    : roof.view();
            if (mode() === 'sim') v.source = 'sim';
            v.noteWarn = noteWarn;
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

        // the car's panel status: roof / blind fields (names unknown until a car sends them: all logged once)
        ctx.signals.watch(PANEL, '1', {
            CentralLockingSystemAndPanelStatus: (s) => {
                if (!lastStruct) log.info('trapa: panel status fields: ' + JSON.stringify(s));
                lastStruct = s;
                const f = panelFields(s);
                const keys = JSON.stringify(f);
                if (keys !== lastRoofKeys) {
                    lastRoofKeys = keys;
                    log.info('trapa: roof fields: ' + (f.glass.length || f.blind.length ? keys : 'none in this struct'));
                }
                if (roof.fromCar(s) && mode() === 'car') repaint();
            },
        }, log).then((r) => log.info('trapa: panel status ' + (r && r.error ? 'not available: ' + r.error : 'subscribed')),
            (e) => log.warn('trapa: panel status: ' + ((e && e.message) || e)));

        // read only: which FZD is in the car (its SGBD index), for the log
        const link = new ReadOnlyDiag(ctx.signals, log);
        let tries = 0, found = false;
        const probe = async () => {
            if (found || tries >= 10) return;
            tries++;
            link.wake(FZD);
            const r = await link.read(FZD, 0xF150, 3000);
            log.info('trapa: FZD 22 F150 -> ' + (r ? hex(r) : 'no answer') + ' (try ' + tries + ')');
            if (r && r[0] === 0x62) {
                found = true;
                const ident = await link.read(FZD, 0xF18A, 3000);
                log.info('trapa: FZD 22 F18A -> ' + (ident ? hex(ident) : 'no answer'));
            }
        };
        try {
            await link.init();
            // asleep or the link not up yet at boot: asked again every minute, 10 times at most
            setTimeout(() => probe().catch((e) => log.warn('trapa: probe ' + e)), 4000);
            setInterval(() => probe().catch((e) => log.warn('trapa: probe ' + e)), 60000);
        } catch (e) { log.warn('trapa: diagnostic link: ' + ((e && e.message) || e)); }

        await render();
        log.info('trapa ready (mode ' + mode() + ')');
    },
});
