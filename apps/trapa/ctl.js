'use strict';
/**
 * ctl.js - the two buttons driving the real roof, by SIMULATING THE ROOF SWITCH: the roof module's routine
 * SHD_ESH_TASTER_STEUERN (31 01 A188, "Simulation des Tasters (Tastendruck)", FZD_G11 description) with
 * ELEMENT 0xB0 (the SHD + ESH switch), RICHTUNG, ZEIT = how long the switch is held (ms).
 *   01 / 02  open / close, first detent: moves only while "held" (ZEIT). On the car (0.4): a 300 ms open press
 *            from closed only lifted the glass (50/497 mm, tilt position), so this is the manual stage.
 *   03 / 04  "Maut" open / close: the second detent, the one-touch run (the module's "Reversieren Mautlauf" is the
 *            anti-pinch reversal of exactly that run). Used for open and close.
 *   A short manual press stops a running roof, as a tap on the switch does.
 *
 * Why the switch and not a motor command: a simulated press goes through the roof module's own logic, the same as a
 * finger on the switch: the blind runs ahead of the glass (DeltaESH-SHD in its coding), the comfort position, and
 * the anti-pinch (EKS) of a normal close. Nothing here moves a motor directly.
 *
 * The app only decides WHICH press and WHEN, from the status the module reports (fzd.js), and refuses when that
 * status is missing, stale, not normalised, or says no:
 *   Trapa   moving -> press again (a press stops a running roof, as on the switch)
 *           closed, blind open   -> open press (the module stops at the comfort position)
 *           closed, blind closed -> open press; once the blind is fully open and the glass still closed, one more
 *           comfort position     -> "100%": one more open press (Trapa itself then closes)
 *           open                 -> close press
 *   Perdea  moving -> press again (stop)
 *           open  -> close press, only with the glass closed and still (the module won't close it over the opening)
 *           closed-> open press; if the glass starts to follow, one press stops it
 *
 *   const c = new Control({ tap: async (dir) => reply, status: () => ({ glass, blind, at }), now, log });
 *   c.glass() / c.blind() / c.full()  -> a note for the screen (what was done or why not)
 *   c.step()                           every poll: carries on a sequence (blind then glass), gives up after 30 s
 */

const OPEN = 0x03, CLOSE = 0x04;            // one-touch (Maut) open / close
const TIP_OPEN = 0x01, TIP_CLOSE = 0x02;    // first detent: used to stop
const TAP_MS = 300;          // a short press, like a tap on the switch
const MIN_GAP = 800;         // ms between two presses
const STALE = 2000;          // status older than this: no press
const SEQ_TIMEOUT = 30000;

const closed = (d) => d.open <= 0.02;
const fullyOpen = (d) => d.open >= 0.95;     // the blind stops a little short of its end (1124/1147 mm on the car)

class Control {
    constructor(o) {
        this.tap = o.tap; this.status = o.status; this.now = o.now || Date.now; this.log = o.log || { info() {}, warn() {} };
        this.last = 0;
        this.seq = null;     // { kind: 'glassAfterBlind' | 'blindOnly', since }
        this.sending = false;
    }

    /** The status a press may rely on, or the reason there is none. */
    _ok() {
        const s = this.status();
        if (!s || !s.at || this.now() - s.at > STALE) return { why: 'Starea trapei nu e la zi: nicio comanda.' };
        const g = s.glass, b = s.blind;
        if (!g || !g.ok || !b || !b.ok) return { why: 'Starea trapei nu se poate citi: nicio comanda.' };
        if (!g.normed || !b.normed) return { why: 'Trapa nu e normata (calibrata): foloseste butonul din plafon.' };
        return { g, b };
    }

    async _press(dir, what) {
        if (this.sending) return 'Astept raspunsul la comanda anterioara...';
        const wait = MIN_GAP - (this.now() - this.last);
        if (wait > 0) return 'Prea repede: mai apasa o data.';
        this.sending = true; this.last = this.now();
        try {
            const r = await this.tap(dir, TAP_MS);
            const res = describe(r);
            this.log.info('trapa: press ' + ({ 1: 'tip open', 2: 'tip close', 3: 'auto open', 4: 'auto close' }[dir] || dir) + ' (' + what + ') -> ' + res.text);
            return res.ok ? what : res.text;
        } catch (e) {
            this.log.warn('trapa: press failed: ' + ((e && e.message) || e));
            return 'Comanda nu a plecat: ' + ((e && e.message) || e);
        } finally { this.sending = false; }
    }

    _stop(d) {
        this.seq = null;
        // a press while it runs stops it: pressed the way it moves, so a press not taken as "stop" can't reverse it
        return this._press(d.moving === 'close' ? TIP_CLOSE : TIP_OPEN, 'Oprit');
    }

    async glass() {
        const s = this._ok(); if (s.why) return s.why;
        const { g, b } = s;
        if (g.moving) return this._stop(g);
        if (b.moving) return this._stop(b);
        if (!closed(g)) { this.seq = null; return this._press(CLOSE, 'Se inchide trapa'); }
        if (fullyOpen(b)) return this._press(OPEN, 'Se deschide trapa');
        this.seq = { kind: 'glassAfterBlind', since: this.now() };
        return this._press(OPEN, 'Se deschide perdeaua, apoi trapa');
    }

    /** From the comfort position: one more open press, to fully open. */
    async full() {
        const s = this._ok(); if (s.why) return s.why;
        const { g } = s;
        if (g.moving) return this._stop(g);
        if (!g.comfort) return 'Trapa nu e in pozitia de confort.';
        return this._press(OPEN, 'Se deschide trapa complet');
    }

    async blind() {
        const s = this._ok(); if (s.why) return s.why;
        const { g, b } = s;
        if (b.moving) return this._stop(b);
        if (g.moving) return this._stop(g);
        if (!closed(b)) {
            if (!closed(g)) return 'Inchide intai trapa: perdeaua nu se inchide peste trapa deschisa.';
            this.seq = null;
            return this._press(CLOSE, 'Se inchide perdeaua');
        }
        this.seq = { kind: 'blindOnly', since: this.now() };
        return this._press(OPEN, 'Se deschide perdeaua');
    }

    /** Called after every status read: carries on or ends a sequence. Returns a note, or null. */
    async step() {
        if (!this.seq) return null;
        if (this.now() - this.seq.since > SEQ_TIMEOUT) { this.seq = null; return 'Secventa oprita (30 s fara rezultat).'; }
        const s = this._ok();
        if (s.why) { this.seq = null; return s.why; }
        const { g, b } = s;
        if (this.seq.kind === 'glassAfterBlind') {
            if (g.moving || !closed(g)) { this.seq = null; return null; }          // the module opened the glass itself
            if (fullyOpen(b) && !b.moving) { this.seq = null; return this._press(OPEN, 'Se deschide trapa'); }
            return null;
        }
        // blindOnly: if the glass starts to follow, stop it; done once the blind stands fully open
        if (g.moving === 'open') { this.seq = null; return this._press(TIP_OPEN, 'Perdea deschisa (trapa oprita)'); }
        if (fullyOpen(b) && !b.moving) this.seq = null;
        return null;
    }
}

const ROUTINE = { 0x00: 'neceruta', 0x01: 'in asteptare', 0x02: 'nu se poate executa', 0x03: 'ruleaza', 0x04: 'gata',
    0x05: 'eroare', 0x06: 'anulata' };
const NRC = { 0x12: 'subfunctie nesuportata', 0x13: 'lungime gresita', 0x22: 'conditii neindeplinite', 0x24: 'ordine gresita',
    0x31: 'valoare in afara domeniului', 0x33: 'acces refuzat (securitate)', 0x7E: 'nu in sesiunea curenta', 0x7F: 'nu in sesiunea curenta' };

/** The module's answer to a press: { ok, text }. */
function describe(r) {
    if (!r || !r.length) return { ok: false, text: 'Modulul nu a raspuns la comanda.' };
    if (r[0] === 0x7F) return { ok: false, text: 'Modulul a refuzat comanda: ' + (NRC[r[2]] || 'cod ' + r[2].toString(16).toUpperCase()) + '.' };
    if (r[0] === 0x71 && r[1] === 0x01 && r[2] === 0xA1 && r[3] === 0x88) {
        const st = r.length > 4 ? r[4] : 0x04;
        if (st === 0x02 || st === 0x05 || st === 0x06) return { ok: false, text: 'Modulul: comanda ' + (ROUTINE[st] || st) + '.' };
        return { ok: true, text: 'acceptata (' + (ROUTINE[st] || st) + ')' };
    }
    return { ok: false, text: 'Raspuns neasteptat la comanda.' };
}

/** The request bytes after 0x31: start routine A188, switch SHD+ESH, direction, press time (ms, big-endian). */
function request(dir, ms) { return [0x01, 0xA1, 0x88, 0xB0, dir, (ms >> 8) & 0xFF, ms & 0xFF]; }

module.exports = { Control, describe, request, OPEN, CLOSE, TIP_OPEN, TIP_CLOSE, TAP_MS };
