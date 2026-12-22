'use strict';
/**
 * lamphold.js - holds chosen lamp outputs of the body controller (BDC, 0x40) on, renewed every second, until they are
 * no longer wanted. Made for the door sill lights and the door handle lights of a G05 X5, but any output works: which
 * ones they are is found on the car (watch() and test()), never assumed.
 *
 * The requests are the ones Ambient config's strobe.js already sends to these body controllers:
 *   kind 'g05' (BDC_G05):  status  22 E3B9 -> 62 E3B9 <a spare byte, then one byte per output>
 *                          control 2F E3B5 <control> <element> <state>
 *   kind 'bdc' (BDC):      status  22 4500, control 2F 4501 (older G-series body controllers)
 *   control 03 shortTermAdjustment (state 01 = on), 00 returnControlToECU (state 00).
 * In the extended session (10 03); 10 01 ends it and the body controller takes every output back.
 *
 * The record layout: the body controllers do not all take the same one (the G87's BDC answered the 3-byte one with
 * NRC 13 "bad length", see grabandrey/idrive-apps Seat Lights), so on NRC 13 the next of LAYOUTS is tried, once, and
 * the one that works is saved.
 *
 * Numbering: an output's number is its byte in the status read (1 = the first byte after the spare one). The element
 * sent is that number + offset (0 on BDC_G05 per strobe.js). test() reads the status back and, if a neighbour lit
 * instead, corrects the offset and saves it.
 *
 * Renewal: the body controller ends a short-term adjustment by itself after some seconds, so every held output is
 * asked for again every RENEW_MS; that also keeps the diagnostic session open. While held nothing else is read.
 * Refusals for now (conditions not correct while driving, busy, no answer, session lost) keep it trying every
 * RETRY_MS; refusals that won't pass (not supported, out of range, security) HARD_FAILS times in a row drop that
 * output (bad) and say so. If the app dies, nothing more is sent: the body controller ends the session by itself.
 *
 *   const h = new LampHold({ diag, log, want: () => [outputs], store: { load(), save(patch) } });
 *   h.start();  h.kick();  await h.stop();
 *   await h.watch(ms, onProgress) -> [{ n, times }]   outputs that switched on while watching
 *   await h.test(n, ms) -> { ok, lit: [n...], why }   output n on for ms (then given back)
 *   h.state 'off' | 'holding' | 'waiting' | 'error'    h.note    h.held (Set)    h.bad (Map n -> why)    h.count
 */
const EventEmitter = require('events');

const BDC = 0x40;
const KINDS = {
    g05: { name: 'BDC_G05', status: [0xE3, 0xB9], control: [0xE3, 0xB5] },
    bdc: { name: 'BDC', status: [0x45, 0x00], control: [0x45, 0x01] },
};
const LAYOUTS = [
    { name: '03 el 01', on: (e) => [0x03, e, 0x01], back: (e) => [0x00, e, 0x00] },
    { name: '03 00 el 01', on: (e) => [0x03, 0x00, e, 0x01], back: (e) => [0x00, 0x00, e, 0x00] },
    { name: '03 el 01 00', on: (e) => [0x03, e, 0x01, 0x00], back: (e) => [0x00, e, 0x00, 0x00] },
    { name: '03 el 00 01', on: (e) => [0x03, e, 0x00, 0x01], back: (e) => [0x00, e, 0x00, 0x00] },
    // the state as a level, not 01 (tried only by variants(), after "out of range")
    { name: '03 el 64', on: (e) => [0x03, e, 0x64], back: (e) => [0x00, e, 0x00] },
    { name: '03 el FF', on: (e) => [0x03, e, 0xFF], back: (e) => [0x00, e, 0x00] },
];
// the element numbering tried by variants(): as the status, then one lower, then one higher
const OFFSETS = [0, -1, 1];
const RENEW_MS = 1000;
const RETRY_MS = 2000;
const IDLE_MS = 250;
const HARD_FAILS = 5;
const TRANSIENT = [0x10, 0x21, 0x22, 0x78, 0x7E, 0x7F];
const HARD = [0x11, 0x12, 0x31, 0x33];
const NRC = { 0x10: 'general reject', 0x11: 'service not supported', 0x12: 'sub-function not supported', 0x13: 'bad length',
    0x21: 'busy', 0x22: 'conditions not correct', 0x31: 'out of range', 0x33: 'security access denied', 0x78: 'pending',
    0x7E: 'not in this session', 0x7F: 'not in this session' };

const hex = (b) => (b || []).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join(' ');
const nrcText = (c) => NRC[c] || ('NRC ' + hex([c]));

class LampHold extends EventEmitter {
    constructor(o) {
        super();
        this.diag = o.diag; this.log = o.log;
        this.want = o.want || (() => []);
        this.store = o.store || { load: () => ({}), save: () => {} };
        this.now = o.now || Date.now;
        this.sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
        const s = this.store.load() || {};
        this.kind = KINDS[s.kind] ? s.kind : null;
        this.layout = Number.isInteger(s.layout) && LAYOUTS[s.layout] ? s.layout : 0;
        this.layoutSure = Number.isInteger(s.layout) && !!LAYOUTS[s.layout];
        this.offset = Number.isInteger(s.offset) ? s.offset : 0;
        this.state = 'off'; this.note = ''; this.count = 0;
        this.held = new Set(); this.bad = new Map(); this._fails = new Map();
        this.session = false; this.heldSince = 0;
        this._jobs = []; this._quit = false; this._wake = null; this._loop = null;
    }

    _say(state, note) {
        if (state === this.state && note === this.note) return;
        this.state = state; this.note = note || '';
        this.emit('change');
    }

    async _ask(sid, data, timeoutMs) {
        const echo = sid === 0x10 ? data.slice(0, 1) : sid === 0x2F ? data.slice(0, 3) : data.slice(0, 2);
        const ok = (u) => (u[0] === sid + 0x40 && echo.every((b, i) => u[i + 1] === b)) || (u[0] === 0x7F && u[1] === sid);
        try {
            this.failed = null;
            return await this.diag.physical(BDC, sid, data, timeoutMs || 1500, ok, { retryBaseMs: 20, maxRetries: 6 });
        } catch (e) { this.failed = String(e && e.message || e); return null; }
    }

    /** The status read (22 E3B9 / 22 4500): [spare, output 1, output 2, ...] or null. */
    async readStatus() {
        if (!this.kind && !(await this.find())) return null;
        const r = await this._ask(0x22, KINDS[this.kind].status, 3000);
        return r && r[0] === 0x62 ? r.slice(3) : null;
    }

    /** Which status read the body controller answers (reads only). */
    async find() {
        for (const k of ['g05', 'bdc']) {
            for (let i = 0; i < 3; i++) {
                const r = await this._ask(0x22, KINDS[k].status, 3000);
                if (r && r[0] === 0x62 && r.length > 4) {
                    this.kind = k;
                    this.store.save({ kind: k });
                    this.log.info('lamps: ' + KINDS[k].name + ', ' + (r.length - 4) + ' outputs');
                    return k;
                }
                if (r && r[0] === 0x7F && r[2] !== 0x21 && r[2] !== 0x78) break;   // refused for good: the other kind
                await this.sleep(500);
            }
        }
        this.log.warn('lamps: the body controller answered neither 22 E3B9 nor 22 4500');
        return null;
    }

    async _session(open) {
        const r = await this._ask(0x10, [open ? 0x03 : 0x01]);
        if (open) this.session = !!(r && r[0] === 0x50);
        else this.session = false;
        return !!(r && r[0] === 0x50);
    }

    /**
     * Output n on (one request). -> true | 'transient:<why>' | 'hard:<why>'. NRC 13 on a layout not yet proven:
     * the next layout, at once.
     */
    async _on(n) {
        const ctl = KINDS[this.kind].control, el = n + this.offset;
        for (;;) {
            const r = await this._ask(0x2F, ctl.concat(LAYOUTS[this.layout].on(el)));
            if (r && r[0] === 0x6F) {
                if (!this.layoutSure) {
                    this.layoutSure = true;
                    this.store.save({ layout: this.layout });
                    this.log.info('lamps: layout ' + LAYOUTS[this.layout].name + ' taken');
                }
                return true;
            }
            if (!r) return 'transient:' + (this.failed || 'no answer');
            const c = r[2];
            if (c === 0x13 && !this.layoutSure && this.layout + 1 < LAYOUTS.length) {
                this.log.info('lamps: layout ' + LAYOUTS[this.layout].name + ' refused (bad length), trying the next');
                this.layout++;
                continue;
            }
            if (c === 0x7E || c === 0x7F) this.session = false;
            if (TRANSIENT.indexOf(c) >= 0) return 'transient:' + nrcText(c);
            return 'hard:' + nrcText(c);
        }
    }

    async _back(n) {
        const ctl = KINDS[this.kind].control, el = n + this.offset;
        await this._ask(0x2F, ctl.concat(LAYOUTS[this.layout].back(el)));
        this.held.delete(n);
    }

    async _releaseAll(why) {
        for (const n of Array.from(this.held)) await this._back(n);
        if (this.session) await this._session(false);
        this.held.clear(); this.heldSince = 0;
        if (why) this.log.info('lamps: given back (' + why + ')');
    }

    start() {
        if (!this._loop) this._loop = this._run().catch((e) => { this.log.error('lamps: ' + (e && e.stack || e)); this._say('error', String(e)); });
        return this;
    }
    kick() { if (this._wake) this._wake(); }
    async _nap(ms) {
        await new Promise((res) => { const t = setTimeout(res, ms); this._wake = () => { clearTimeout(t); res(); }; });
        this._wake = null;
    }

    async stop() {
        this._quit = true; this.kick();
        try { await this._loop; } catch (e) { /* logged */ }
        this._loop = null;
    }

    /** fn run with the transport to ourselves: the loop gives everything back first, and holds again after. */
    _exclusive(fn) {
        return new Promise((resolve, reject) => { this._jobs.push({ fn, resolve, reject }); this.kick(); });
    }

    async _run() {
        while (!this._quit) {
            if (this._jobs.length) {
                const j = this._jobs.shift();
                if (this.held.size || this.session) await this._releaseAll('finding lights');
                try { j.resolve(await j.fn()); } catch (e) { j.reject(e); }
                continue;
            }
            let want = [];
            try { want = (this.want() || []).filter((n, i, a) => Number.isInteger(n) && n > 0 && a.indexOf(n) === i && !this.bad.has(n)); } catch (e) { this.log.warn('lamps: want: ' + e); }
            if (!want.length) {
                if (this.held.size || this.session) await this._releaseAll('not wanted now');
                this._say('off', '');
                await this._nap(IDLE_MS);
                continue;
            }
            const t0 = this.now();
            if (!this.kind && !(await this.find())) { this._say('error', 'body controller lamp status not answered'); await this._nap(RETRY_MS * 5); continue; }
            for (const n of Array.from(this.held)) if (want.indexOf(n) < 0) await this._back(n);
            if (!this.session && !(await this._session(true))) {
                this._say('waiting', 'diagnostic session refused, trying again');
                await this._nap(RETRY_MS);
                continue;
            }
            let refused = null;
            for (const n of want) {
                if (this._jobs.length || this._quit) break;
                const r = await this._on(n);
                if (r === true) {
                    if (!this.held.size) this.heldSince = this.now();
                    if (!this.held.has(n)) this.log.info('lamps: output ' + n + ' on');
                    this.held.add(n); this._fails.delete(n); this.count++;
                    continue;
                }
                this.held.delete(n);
                refused = r.slice(r.indexOf(':') + 1);
                if (r.indexOf('hard:') === 0) {
                    const f = (this._fails.get(n) || 0) + 1;
                    this._fails.set(n, f);
                    if (f >= HARD_FAILS) {
                        this.bad.set(n, refused);
                        this.log.warn('lamps: output ' + n + ' dropped: ' + refused);
                        this.emit('bad', n, refused);
                    }
                }
            }
            if (this.held.size === want.length) this._say('holding', '');
            else this._say('waiting', 'refused for now (' + refused + '), trying again');
            const wait = (this.held.size ? RENEW_MS : RETRY_MS) - (this.now() - t0);
            if (wait > 0) await this._nap(wait);
        }
        await this._releaseAll('stopped');
        this._say('off', '');
    }

    /** Watch the outputs for ms: those that switch on (off at the start) -> [{ n, times }], the most seen first. */
    watch(ms, onProgress) {
        return this._exclusive(async () => {
            const base = await this.readStatus();
            if (!base) return { ok: false, why: 'the body controller did not answer the lamp status', seen: [] };
            const seen = new Map(), t0 = this.now();
            while (this.now() - t0 < ms && !this._quit) {
                await this.sleep(600);
                const s = await this.readStatus();
                if (!s) continue;
                for (let i = 1; i < s.length && i < base.length; i++) {
                    if (!base[i] && s[i]) seen.set(i, (seen.get(i) || 0) + 1);
                }
                if (onProgress) onProgress({ left: Math.max(0, ms - (this.now() - t0)), seen: Array.from(seen.keys()), now: s });
            }
            const list = Array.from(seen.entries()).map(([n, times]) => ({ n, times })).sort((a, b) => b.times - a.times || a.n - b.n);
            this.log.info('lamps: watched ' + Math.round(ms / 1000) + ' s, switched on: ' + (list.map((x) => x.n).join(', ') || 'none'));
            return { ok: true, seen: list, outputs: base.length - 1 };
        });
    }

    /**
     * Output n refused (out of range / not supported / bad length) as the status numbers it: every record layout
     * with every numbering of OFFSETS, one request each; the first the body controller takes is kept (saved).
     * -> { ok, why }: why counts the refusals, e.g. "refused in every form (out of range x18)". Each is logged.
     */
    async _variants(n) {
        const ctl = KINDS[this.kind].control, seen = {};
        for (let li = 0; li < LAYOUTS.length; li++) {
            for (const off of OFFSETS) {
                const el = n + off;
                if (el < 0 || el > 255) continue;
                const req = ctl.concat(LAYOUTS[li].on(el));
                const r = await this._ask(0x2F, req);
                const what = !r ? 'no answer' : r[0] === 0x6F ? 'taken' : r[0] === 0x7F ? nrcText(r[2]) : hex(r.slice(0, 4));
                this.log.info('lamps: variant 2F ' + hex(req) + ' -> ' + what);
                if (r && r[0] === 0x6F) {
                    this.layout = li; this.layoutSure = true; this.offset = off;
                    this.store.save({ layout: li, offset: off });
                    this.log.info('lamps: output ' + n + ' taken as ' + LAYOUTS[li].name + ', element ' + el + ' (offset ' + off + ')');
                    return { ok: true };
                }
                seen[what] = (seen[what] || 0) + 1;
                if (r && r[0] === 0x7F && (r[2] === 0x7E || r[2] === 0x7F)) await this._session(true);
            }
        }
        return { ok: false, why: 'refused in every form (' + Object.keys(seen).map((k) => k + ' x' + seen[k]).join(', ') + ')' };
    }

    /** Output n on for ms, then given back: { ok, lit, why }. Corrects the numbering offset when a neighbour lit. */
    test(n, ms) {
        return this._exclusive(async () => {
            const before = await this.readStatus();
            if (!before) return { ok: false, lit: [], why: 'the body controller did not answer the lamp status' };
            if (!(await this._session(true))) return { ok: false, lit: [], why: 'diagnostic session refused' };
            let lit = [], el = n + this.offset;
            try {
                let r = await this._on(n);
                if (r !== true && /out of range|not supported|bad length/.test(r)) {
                    const v = await this._variants(n);
                    r = v.ok ? true : 'hard:' + v.why;
                    el = n + this.offset;
                }
                if (r !== true) return { ok: false, lit: [], why: r.slice(r.indexOf(':') + 1) };
                await this.sleep(300);
                const after = await this.readStatus();
                if (after) for (let i = 1; i < after.length && i < before.length; i++) if (!before[i] && after[i]) lit.push(i);
                if (lit.indexOf(n) < 0 && lit.length === 1 && Math.abs(lit[0] - n) === 1) {
                    this.offset = el - lit[0];
                    this.store.save({ offset: this.offset });
                    this.log.info('lamps: element ' + el + ' lit output ' + lit[0] + ': numbering offset now ' + this.offset);
                    await this._ask(0x2F, KINDS[this.kind].control.concat(LAYOUTS[this.layout].back(el)));
                    const again = await this._on(n);
                    if (again !== true) return { ok: false, lit, why: again.slice(again.indexOf(':') + 1) };
                }
                el = n + this.offset;
                const t0 = this.now();
                while (this.now() - t0 < ms && !this._quit) {
                    await this.sleep(RENEW_MS);
                    await this._on(n);
                }
                this.log.info('lamps: test of output ' + n + ', lit: ' + (lit.join(', ') || 'nothing in the status'));
                return { ok: true, lit };
            } finally {
                await this._ask(0x2F, KINDS[this.kind].control.concat(LAYOUTS[this.layout].back(el)));
                await this._session(false);
            }
        });
    }
}

module.exports = { LampHold, KINDS, LAYOUTS, RENEW_MS, RETRY_MS, HARD_FAILS, hex };
