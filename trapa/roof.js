'use strict';
/**
 * roof.js - the panoramic roof as the app sees it: the front glass panel and the roller blind (sunblind), each a
 * position 0 (closed) .. 1 (fully open), and whether it is moving. Two sources:
 *
 *   simulated  the buttons move a model of the roof with the car's own rules (the FZD's): the glass opens only with
 *              the blind open, so opening the glass opens the blind first; the blind does not close over an open
 *              glass ("close the roof first"). Nothing is sent to the car.
 *   car        the positions the car reports (DoorsWindowsRoofMirrors.CentralLockingSystemAndPanelStatus, fields
 *              whose names say roof / blind: parsed by panelFields()). The buttons send nothing in this version.
 *
 * Pure and testable: time comes from now(), no timers here (main.js ticks it).
 *
 *   const r = new Roof({ now });
 *   r.press('glass' | 'blind')    open / close / stop, as the roof switch does: moving -> stop; else toward the other end
 *   r.tick()                      moves the simulated parts; returns true while anything moves
 *   r.view()                      { glass, blind, moving: { glass, blind }, note, source }
 *   r.fromCar(struct)             a CentralLockingSystemAndPanelStatus value: the roof fields it has, or null
 */

const GLASS_S = 9;      // seconds closed -> fully open (about the real G05 roof)
const BLIND_S = 7;

/* names that say "roof" or "blind" in BMW's German/English field names */
const ROOF_RE = /(sunroof|slidingroof|roof|dach|shd|panorama|glass|glas)/i;
const BLIND_RE = /(rollo|blind|shade|sonnen|visor|sunblind)/i;
const OPEN_RE = /(OFFEN|OPEN|GEOEFFNET|AUF\b)/i;
const CLOSED_RE = /(GESCHLOSSEN|CLOSED|ZU\b|SHUT)/i;
const TILT_RE = /(ANGEHOBEN|GEKIPPT|TILT|HUB|LIFT)/i;
const INVALID_RE = /(UNGUELTIG|INVALID|UNBEKANNT|UNKNOWN|NICHT_VERBAUT|NOT_INSTALLED)/i;

/** One field's value as a position: 0..1, 'tilt', or null when it says nothing usable. */
function position(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'object') {
        // a nested struct: its first field that gives a position
        for (const k of Object.keys(v)) { const p = position(v[k]); if (p !== null) return p; }
        return null;
    }
    if (typeof v === 'number') {
        if (!Number.isFinite(v) || v < 0) return null;
        if (v <= 1) return v;                 // a 0/1 flag or a fraction
        if (v <= 100) return v / 100;         // a percentage
        return null;
    }
    const s = String(v);
    if (INVALID_RE.test(s)) return null;
    if (TILT_RE.test(s)) return 'tilt';
    if (CLOSED_RE.test(s)) return 0;
    if (OPEN_RE.test(s)) return 1;
    return null;
}

/** The roof and blind fields of a panel status struct: { glass: [[key, raw, pos]], blind: [...] } (empty lists if none). */
function panelFields(struct) {
    const out = { glass: [], blind: [] };
    if (!struct || typeof struct !== 'object') return out;
    for (const k of Object.keys(struct)) {
        if (/door|tuer|window|fenster|mirror|spiegel|tailgate|heckklappe|hood|haube|lock/i.test(k) && !ROOF_RE.test(k) && !BLIND_RE.test(k)) continue;
        const which = BLIND_RE.test(k) ? 'blind' : ROOF_RE.test(k) ? 'glass' : null;
        if (!which) continue;
        out[which].push([k, struct[k], position(struct[k])]);
    }
    return out;
}

class Roof {
    constructor(o) {
        o = o || {};
        this.now = o.now || Date.now;
        this.glass = 0; this.blind = 0;          // simulated positions
        this.target = { glass: null, blind: null };
        this.queue = [];                          // simulated: a move that waits for another (glass after blind)
        this.last = this.now();
        this.note = '';
        this.car = null;                          // { glass, blind, tilt, at } from the car, or null
    }

    get source() { return this.car ? 'car' : 'sim'; }

    moving(part) { return this.target[part] !== null; }

    /* simulated: start moving part toward to (0 or 1) */
    _go(part, to) { this.target[part] = to; }

    _stopAll() { this.target.glass = null; this.target.blind = null; this.queue = []; }

    /** A press of the glass or the blind button: what the roof switch does. Returns the note shown under the picture. */
    press(part) {
        this.tick();
        if (this.moving('glass') || this.moving('blind')) {
            this._stopAll();
            return (this.note = 'Oprit');
        }
        if (part === 'glass') {
            if (this.glass > 0.02) { this._go('glass', 0); return (this.note = 'Se inchide trapa'); }
            if (this.blind < 0.98) {
                // the car's rule: the blind opens first, then the glass
                this._go('blind', 1);
                this.queue = [['glass', 1]];
                return (this.note = 'Perdeaua se deschide intai, apoi trapa');
            }
            this._go('glass', 1);
            return (this.note = 'Se deschide trapa');
        }
        if (this.blind > 0.02) {
            if (this.glass > 0.02) return (this.note = 'Inchide intai trapa: perdeaua nu se inchide peste trapa deschisa');
            this._go('blind', 0);
            return (this.note = 'Se inchide perdeaua');
        }
        this._go('blind', 1);
        return (this.note = 'Se deschide perdeaua');
    }

    /** Moves the simulated parts by the time since the last tick. True while anything moves. */
    tick() {
        const t = this.now(), dt = Math.max(0, (t - this.last) / 1000);
        this.last = t;
        const step = (part, secs) => {
            const to = this.target[part];
            if (to === null) return;
            const d = dt / secs;
            this[part] = to > this[part] ? Math.min(to, this[part] + d) : Math.max(to, this[part] - d);
            if (this[part] === to) {
                this.target[part] = null;
                const next = this.queue.shift();
                if (next) this._go(next[0], next[1]);
                else if (/^Se (deschide|inchide)/.test(this.note) || /intai, apoi/.test(this.note)) this.note = '';
            }
        };
        step('blind', BLIND_S);
        step('glass', GLASS_S);
        return this.moving('glass') || this.moving('blind');
    }

    /** The car's panel status: keeps the roof fields it has. Returns the parsed fields (for the log), or null. */
    fromCar(struct) {
        const f = panelFields(struct);
        if (!f.glass.length && !f.blind.length) return null;
        const pick = (list) => { const hit = list.find((x) => x[2] !== null); return hit ? hit[2] : null; };
        const g = pick(f.glass), b = pick(f.blind);
        this.car = { glass: g === 'tilt' ? 0 : g, tilt: g === 'tilt', blind: b === 'tilt' ? null : b, at: this.now() };
        return f;
    }

    view() {
        if (this.car) {
            return { source: 'car', glass: this.car.glass, blind: this.car.blind, tilt: this.car.tilt,
                moving: { glass: false, blind: false }, note: this.note };
        }
        return { source: 'sim', glass: this.glass, blind: this.blind, tilt: false,
            moving: { glass: this.moving('glass'), blind: this.moving('blind') },
            glassTo: this.target.glass, blindTo: this.target.blind, note: this.note };
    }
}

module.exports = { Roof, panelFields, position, GLASS_S, BLIND_S };
