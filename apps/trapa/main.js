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
        const info = { fzd: 'FZD: se citeste...', ident: '', status: ['Stare: nimic primit inca'] };
        const cut = (x, n) => (x.length > n ? x.slice(0, n - 2) + '..' : x);
        const diagLines = () => {
            const out = ['DATE PENTRU VERSIUNEA URMATOARE'];
            hexLines(info.fzd, 'F150').forEach((l) => out.push(l));
            if (info.ident) hexLines(info.ident, 'F18A').forEach((l) => out.push(l));
            return out.concat(info.status);
        };
        // 'FZD F150: 62 F1 50 ...' split so each line fits the left column
        const hexLines = (txt, tag) => {
            if (!/^[0-9A-F ]+$/.test(txt)) return [cut(txt, 44)];
            const b = txt.split(' '), out = [];
            for (let i = 0; i < b.length; i += 12) out.push((i ? '   ' : tag + ': ') + b.slice(i, i + 12).join(' '));
            return out.slice(0, 3);
        };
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

        // the car's panel status: roof / blind fields (names unknown until a car sends them: all logged once)
        ctx.signals.watch(PANEL, '1', {
            CentralLockingSystemAndPanelStatus: (s) => {
                if (!lastStruct) log.info('trapa: panel status fields: ' + JSON.stringify(s));
                const all = s && typeof s === 'object' ? Object.keys(s) : [];
                const rf = panelFields(s), hits = rf.glass.concat(rf.blind);
                info.status = hits.length
                    ? ['Campuri trapa:'].concat(hits.slice(0, 5).map((h) => cut(h[0] + '=' + JSON.stringify(h[1]), 44)))
                    : ['Fara campuri trapa (' + all.length + ' campuri):'].concat(
                        [all.slice(0, 3).join(', '), all.slice(3, 6).join(', ')].filter(Boolean).map((x) => cut(x, 44)));
                lastStruct = s;
                const f = panelFields(s);
                const keys = JSON.stringify(f);
                if (keys !== lastRoofKeys) {
                    lastRoofKeys = keys;
                    log.info('trapa: roof fields: ' + (f.glass.length || f.blind.length ? keys : 'none in this struct'));
                }
                if (roof.fromCar(s) && mode() === 'car') repaint();
            },
        }, log).then((r) => {
            log.info('trapa: panel status ' + (r && r.error ? 'not available: ' + r.error : 'subscribed'));
            if (r && r.error) { info.status = [cut('Stare: indisponibila (' + r.error + ')', 44)]; repaint(); }
        },
            (e) => log.warn('trapa: panel status: ' + ((e && e.message) || e)));
        // (a status interface the car does not offer shows up as an error result above: said on screen too)

        // read only: which FZD is in the car (its SGBD index), for the log
        const link = new ReadOnlyDiag(ctx.signals, log);
        let tries = 0, found = false;
        const probe = async () => {
            if (found || tries >= 10) return;
            tries++;
            link.wake(FZD);
            const r = await link.read(FZD, 0xF150, 3000);
            log.info('trapa: FZD 22 F150 -> ' + (r ? hex(r) : 'no answer') + ' (try ' + tries + ')');
            info.fzd = r ? hex(r) : 'FZD: niciun raspuns (incercarea ' + tries + ' din 10)';
            repaint();
            if (r && r[0] === 0x62) {
                found = true;
                const ident = await link.read(FZD, 0xF18A, 3000);
                log.info('trapa: FZD 22 F18A -> ' + (ident ? hex(ident) : 'no answer'));
                info.ident = ident ? hex(ident) : '';
                repaint();
            }
        };
        try {
            await link.init();
            // asleep or the link not up yet at boot: asked again every minute, 10 times at most
            const run = () => probe().catch((e) => {
                log.warn('trapa: probe ' + e);
                info.fzd = cut('FZD: eroare ' + ((e && e.message) || e) + ' (' + tries + '/10)', 44);
                repaint();
            });
            setTimeout(run, 4000);
            setInterval(run, 60000);
        } catch (e) {
            log.warn('trapa: diagnostic link: ' + ((e && e.message) || e));
            info.fzd = cut('FZD: legatura de diagnoza indisponibila', 44);
        }

        await render();
        log.info('trapa ready (mode ' + mode() + ')');
    },
});
