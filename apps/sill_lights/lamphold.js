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
    { name: '03 el 01', on: (e) => [0x03, e, 0x01], off: (e) => [0x03, e, 0x00], back: (e) => [0x00, e, 0x00] },
    { name: '03 00 el 01', on: (e) => [0x03, 0x00, e, 0x01], off: (e) => [0x03, 0x00, e, 0x00], back: (e) => [0x00, 0x00, e, 0x00] },
    { name: '03 el 01 00', on: (e) => [0x03, e, 0x01, 0x00], off: (e) => [0x03, e, 0x00, 0x00], back: (e) => [0x00, e, 0x00, 0x00] },
    { name: '03 el 00 01', on: (e) => [0x03, e, 0x00, 0x01], off: (e) => [0x03, e, 0x00, 0x00], back: (e) => [0x00, e, 0x00, 0x00] },
    // the state as a level, not 01 (tried only by variants(), after "out of range")
    { name: '03 el 64', on: (e) => [0x03, e, 0x64], off: (e) => [0x03, e, 0x00], back: (e) => [0x00, e, 0x00] },
    { name: '03 el FF', on: (e) => [0x03, e, 0xFF], off: (e) => [0x03, e, 0x00], back: (e) => [0x00, e, 0x00] },
];
// The body controller's light functions (strobe.js): 2E D542 00 <function> <time in 10 ms, 2 bytes> switches one of
// the car's own light functions on, and the body controller ends it by itself after the time (time 0: at once). An
// output the lamp control refuses may still be lit by its function. Held functions are numbered FN_BASE + function.
const FN = [0xD5, 0x42];
const FN_BASE = 1000;
const FN_HOLD = 300;             // 3 s, renewed every RENEW_MS: dark within 3 s if the app goes
const FN_SCAN = [1, 0x7F];       // the functions scanned
const FN_SCAN_TIME = 100;        // 1 s lit at most per function while scanning
const isFn = (n) => n >= FN_BASE;
const RENEW_MS = 1000;
const RETRY_MS = 2000;
const IDLE_MS = 250;
const STATUS_EVERY_MS = 2000;     // the lamp status read this often while watchStatus() asks for it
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
        this.map = s.map && typeof s.map === 'object' ? Object.assign({}, s.map) : {};
        this.state = 'off'; this.note = ''; this.count = 0;
        this.held = new Set(); this.bad = new Map(); this._fails = new Map();
        this.session = false; this.heldSince = 0;
        this._jobs = []; this._quit = false; this._wake = null; this._loop = null;
        // the lamp status read now and then while o.watchStatus() says so (e.g. the low beam for Lights on in reverse):
        // h.status [spare, output 1, ...] or null, h.statusAt
        this.watchStatus = o.watchStatus || (() => false);
        this.status = null; this.statusAt = 0;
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
        if (isFn(n)) return this._fnOn(n - FN_BASE, FN_HOLD);
        const ctl = KINDS[this.kind].control, own = !!this.map[n];
        for (;;) {
            const cmd = this._cmd(n);
            const r = await this._ask(0x2F, ctl.concat(LAYOUTS[cmd.layout].on(cmd.el)));
            if (r && r[0] === 0x6F) {
                if (!own && !this.layoutSure) {
                    this.layoutSure = true;
                    this.store.save({ layout: this.layout });
                    this.log.info('lamps: layout ' + LAYOUTS[this.layout].name + ' taken');
                }
                return true;
            }
            if (!r) return 'transient:' + (this.failed || 'no answer');
            const c = r[2];
            if (c === 0x13 && !own && !this.layoutSure && this.layout + 1 < LAYOUTS.length) {
                this.log.info('lamps: layout ' + LAYOUTS[this.layout].name + ' refused (bad length), trying the next');
                this.layout++;
                continue;
            }
            if (c === 0x7E || c === 0x7F) this.session = false;
            if (TRANSIENT.indexOf(c) >= 0) return 'transient:' + nrcText(c);
            return 'hard:' + nrcText(c);
        }
    }

    /** Light function fn on for ticks x 10 ms (0: off). -> true | 'transient:<why>' | 'hard:<why>' */
    async _fnOn(fn, ticks) {
        const r = await this._ask(0x2E, FN.concat([0x00, fn & 0xFF, (ticks >> 8) & 0xFF, ticks & 0xFF]));
        if (r && r[0] === 0x6E) return true;
        if (!r) return 'transient:' + (this.failed || 'no answer');
        const c = r[2];
        if (c === 0x7E || c === 0x7F) this.session = false;
        return (TRANSIENT.indexOf(c) >= 0 ? 'transient:' : 'hard:') + nrcText(c);
    }

    /**
     * Element el given back to the body controller. returnControlToECU (00) takes no state, so the short record
     * (2F E3B5 00 el) first; the long one (00 el 00) left a G05's handles lit until the body controller's own timeout
     * (~15 s). If the short one is refused: switched off (03 el 00) then the long one, but not while a light function is
     * held (that would keep the output dark under it, e.g. Function 19's handles for ~15 s). What the unit takes is kept.
     */
    async _giveBack(layout, el) {
        const ctl = KINDS[this.kind].control, L = LAYOUTS[layout];
        const short = layout === 1 ? [0x00, 0x00, el] : [0x00, el];
        if (this.shortBack !== false) {
            const r = await this._ask(0x2F, ctl.concat(short));
            const ok = !!(r && r[0] === 0x6F);
            if (this.shortBack === undefined) this.log.info('lamps: give back 2F ' + hex(ctl.concat(short)) + ' -> ' + (ok ? 'taken' : r ? hex(r.slice(0, 3)) : 'no answer'));
            if (ok) { this.shortBack = true; return; }
            if (r && r[0] === 0x7F && (r[2] === 0x13 || r[2] === 0x31 || r[2] === 0x12)) this.shortBack = false;
        }
        const fnHeld = (this._wantNow || []).some((x) => isFn(x));
        if (!fnHeld) await this._ask(0x2F, ctl.concat(L.off(el)));
        await this._ask(0x2F, ctl.concat(L.back(el)));
    }

    async _back(n) {
        if (isFn(n)) { await this._fnOn(n - FN_BASE, 0); this.held.delete(n); return; }
        const c = this._cmd(n);
        await this._giveBack(c.layout, c.el);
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
            if (this.watchStatus() && this.now() - this.statusAt >= STATUS_EVERY_MS) {
                this.statusAt = this.now();
                const st = await this.readStatus();
                if (st) this.status = st;
            }
            let want = [];
            try { want = (this.want() || []).filter((n, i, a) => Number.isInteger(n) && n > 0 && a.indexOf(n) === i && !this.bad.has(n)); } catch (e) { this.log.warn('lamps: want: ' + e); }
            this._wantNow = want;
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
            // with several ways to one light (functions for standing and for driving), one held is enough
            if (this.held.size === want.length) this._say('holding', '');
            else if (this.held.size) this._say('holding', 'some refused for now (' + refused + ')');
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
            const fnRead = async () => { const r = await this._ask(0x22, FN, 3000); return r && r[0] === 0x62 ? r.slice(3) : null; };
            const fnBase = await fnRead(), fnSeen = new Set();
            this.log.info('lamps: watch: outputs ' + hex(base) + (fnBase ? ' | D542 ' + hex(fnBase) : ' | D542 not answered'));
            let polls = 0;
            const seen = new Map(), t0 = this.now();
            while (this.now() - t0 < ms && !this._quit) {
                await this.sleep(600);
                const s = await this.readStatus();
                if (!s) continue;
                for (let i = 1; i < s.length && i < base.length; i++) {
                    if (!base[i] && s[i]) {
                        if (!seen.has(i)) this.log.info('lamps: watch: output ' + i + ' on');
                        seen.set(i, (seen.get(i) || 0) + 1);
                    }
                }
                if (fnBase && (++polls % 3 === 0)) {
                    const f = await fnRead();
                    if (f) for (let i = 0; i < f.length && i < fnBase.length; i++) {
                        if (f[i] !== fnBase[i] && !fnSeen.has(i)) { fnSeen.add(i); this.log.info('lamps: watch: D542 byte ' + i + ' ' + hex([fnBase[i]]) + ' -> ' + hex([f[i]]) + ' (' + hex(f) + ')'); }
                    }
                }
                if (onProgress) onProgress({ left: Math.max(0, ms - (this.now() - t0)), seen: Array.from(seen.keys()), now: s });
            }
            const list = Array.from(seen.entries()).map(([n, times]) => ({ n, times })).sort((a, b) => b.times - a.times || a.n - b.n);
            this.log.info('lamps: watched ' + Math.round(ms / 1000) + ' s, switched on: ' + (list.map((x) => x.n).join(', ') || 'none'));
            return { ok: true, seen: list, outputs: base.length - 1 };
        });
    }

    /**
     * Every light function of FN_SCAN on for at most FN_SCAN_TIME, one at a time, the outputs read after each: every
     * function that lights output n (found, in order; fn and lit: the first). Each function's answer and what it lit are logged.
     * -> { ok, fn, lit, tried, why }   (the car's lights flash meanwhile: parked only, the caller checks)
     */
    scanFunctions(n, onProgress) {
        return this._exclusive(async () => {
            const base = await this.readStatus();
            if (!base) return { ok: false, why: 'the body controller did not answer the lamp status' };
            if (!(await this._session(true))) return { ok: false, why: 'diagnostic session refused' };
            let tried = 0, taken = 0;
            const found = [];
            try {
                for (let fn = FN_SCAN[0]; fn <= FN_SCAN[1] && !this._quit; fn++) {
                    if (onProgress) onProgress({ fn, taken });
                    const r = await this._fnOn(fn, FN_SCAN_TIME);
                    tried++;
                    if (r !== true) {
                        this.log.info('lamps: function ' + hex([fn]) + ': ' + r.slice(r.indexOf(':') + 1));
                        if (/not in this session/.test(r)) await this._session(true);
                        continue;
                    }
                    taken++;
                    // read three times across the second it is on: flashing lamps (hazards, indicators) are
                    // dark half the time, one read could miss them
                    const lit = [];
                    for (let k = 0; k < 3; k++) {
                        await this.sleep(k ? 250 : 300);
                        const s = await this.readStatus();
                        if (s) for (let i = 1; i < s.length && i < base.length; i++) if (!base[i] && s[i] && lit.indexOf(i) < 0) lit.push(i);
                    }
                    lit.sort((a, b) => a - b);
                    await this._fnOn(fn, 0);
                    this.log.info('lamps: function ' + hex([fn]) + ' taken, lit: ' + (lit.join(', ') || 'no output'));
                    if (lit.indexOf(n) >= 0) found.push({ fn, lit });
                    await this.sleep(250);
                }
            } finally { await this._session(false); }
            if (found.length) return { ok: true, fn: found[0].fn, lit: found[0].lit, found, tried };
            return { ok: false, tried, found, why: 'no light function lit output ' + n + ' (' + taken + ' of ' + tried + ' taken)' };
        });
    }

    /** Light function fn on for ms (the car times it), then off: { ok, why }. */
    testFunction(fn, ms) {
        return this._exclusive(async () => {
            if (!this.kind && !(await this.find())) return { ok: false, why: 'the body controller did not answer the lamp status' };
            if (!(await this._session(true))) return { ok: false, why: 'diagnostic session refused' };
            try {
                const r = await this._fnOn(fn, Math.round(ms / 10));
                if (r !== true) return { ok: false, why: r.slice(r.indexOf(':') + 1) };
                await this.sleep(ms);
                return { ok: true };
            } finally { await this._fnOn(fn, 0); await this._session(false); }
        });
    }

    /** The request that lights output n: its own (found by test(), saved), else the shared layout and numbering. */
    _cmd(n) {
        const m = this.map[n];
        if (m && LAYOUTS[m.layout]) return { el: m.el, layout: m.layout };
        return { el: n + this.offset, layout: this.layout };
    }

    /**
     * Output n on for ms, then given back: { ok, lit, req, why }. Every request form is tried (LAYOUTS, element n,
     * n - 1, n + 1; output n's own saved one first) until the status read shows output n itself lit: a request taken
     * that lights another output (a neighbour) is given back at once and the next one tried. The one that works is
     * saved for output n. Needs output n dark first (the read could not tell otherwise).
     */
    test(n, ms) {
        return this._exclusive(async () => {
            const base = await this.readStatus();
            if (!base) return { ok: false, lit: [], why: 'the body controller did not answer the lamp status' };
            if (base[n]) return { ok: false, lit: [], why: 'output ' + n + ' is lit now: close the doors, wait until it is dark' };
            if (!(await this._session(true))) return { ok: false, lit: [], why: 'diagnostic session refused' };
            const ctl = KINDS[this.kind].control, seen = {}, tries = [], key = (t) => t.layout + ':' + t.el;
            const add = (t) => { if (t.el >= 0 && t.el <= 255 && !tries.some((x) => key(x) === key(t))) tries.push(t); };
            if (this.map[n]) add(this.map[n]);
            for (let li = 0; li < LAYOUTS.length; li++) for (const off of [this.offset, -1, 0, 1]) add({ layout: li, el: n + off });
            let found = null;
            try {
                for (const t of tries) {
                    const req = ctl.concat(LAYOUTS[t.layout].on(t.el));
                    const r = await this._ask(0x2F, req);
                    let what = !r ? 'no answer' : r[0] === 0x6F ? 'taken' : r[0] === 0x7F ? nrcText(r[2]) : hex(r.slice(0, 4));
                    if (r && r[0] === 0x6F) {
                        await this.sleep(300);
                        const s = await this.readStatus(), lit = [];
                        if (s) for (let i = 1; i < s.length && i < base.length; i++) if (!base[i] && s[i]) lit.push(i);
                        if (lit.indexOf(n) >= 0) {
                            found = { t, lit, req };
                            this.log.info('lamps: output ' + n + ': 2F ' + hex(req) + ' lights it (status on: ' + lit.join(', ') + ')');
                            break;
                        }
                        what = 'taken, lit ' + (lit.join(', ') || 'nothing');
                        await this._ask(0x2F, ctl.concat(LAYOUTS[t.layout].back(t.el)));
                        await this.sleep(200);
                    }
                    this.log.info('lamps: output ' + n + ': 2F ' + hex(req) + ' -> ' + what);
                    const k = what.indexOf('taken') === 0 ? 'lit another output' : what;
                    seen[k] = (seen[k] || 0) + 1;
                    if (r && r[0] === 0x7F && (r[2] === 0x7E || r[2] === 0x7F)) await this._session(true);
                }
                if (!found) return { ok: false, lit: [], why: 'refused in every form (' + Object.keys(seen).map((k) => k + ' x' + seen[k]).join(', ') + ')' };
                this.map[n] = found.t;
                this.store.save({ map: Object.assign({}, this.map) });
                const t0 = this.now();
                while (this.now() - t0 < ms && !this._quit) {
                    await this.sleep(RENEW_MS);
                    await this._ask(0x2F, found.req);
                }
                return { ok: true, lit: found.lit, req: '2F ' + hex(found.req) };
            } finally {
                if (found) await this._giveBack(found.t.layout, found.t.el);
                await this._session(false);
            }
        });
    }
}

module.exports = { LampHold, KINDS, LAYOUTS, FN_BASE, isFn, RENEW_MS, RETRY_MS, HARD_FAILS, hex };
