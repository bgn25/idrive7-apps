'use strict';
/* node kit/tools/test_sill_lights.js - lamphold.js against a fake BDC_G05 (no car, no SDK). */
const assert = require('assert');
const { LampHold } = require('../../apps/sill_lights/lamphold');

function fakeBdc(o) {
    o = o || {};
    const outs = new Array(65).fill(0);            // [spare, output 1..64]
    const forced = new Set();
    const sent = [];
    let session = 1, holdUntil = {}, clock = 0;
    const layoutLen = o.layoutLen || 3;            // the record length the unit takes after 2F E3B5
    const shift = o.shift || 0;                    // element e drives output e + shift
    const diag = {
        async physical(target, sid, data) {
            sent.push([sid].concat(data));
            clock += 50;
            if (o.refuse && o.refuse(sid, data)) return [0x7F, sid, o.refuse(sid, data)];
            if (sid === 0x10) { session = data[0]; if (session === 1) { forced.clear(); } return [0x50, data[0]]; }
            if (sid === 0x22 && data[0] === 0xE3 && data[1] === 0xB9) {
                const s = outs.slice();
                forced.forEach((n) => { if (holdUntil[n] > clock) s[n] = 1; });
                return [0x62, 0xE3, 0xB9].concat(s);
            }
            if (sid === 0x22) return [0x7F, 0x22, 0x31];
            if (sid === 0x2F && data[0] === 0xE3 && data[1] === 0xB5) {
                if (session !== 3) return [0x7F, 0x2F, 0x7E];
                const rec = data.slice(2);
                if (rec.length !== layoutLen) return [0x7F, 0x2F, 0x13];
                const el = layoutLen === 4 && o.twoByte ? rec[2] : rec[1];
                const n = el + shift;
                if (rec[0] === 0x03) { forced.add(n); holdUntil[n] = clock + 10000; } else forced.delete(n);
                return [0x6F, 0xE3, 0xB5, rec[0]];
            }
            return [0x7F, sid, 0x11];
        },
    };
    return { diag, outs, forced, sent, lit: (n) => forced.has(n), tick: (ms) => { clock += ms; } };
}
const log = { info() {}, warn() {}, error(e) { console.error(e); } };
const store = () => { let s = {}; return { load: () => s, save: (p) => { s = Object.assign({}, s, p); }, get: () => s }; };
const fast = { sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) };

(async () => {
    // 1. hold two outputs, give them back when not wanted
    {
        const car = fakeBdc(), st = store();
        let want = [23, 24];
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => want, store: st }, fast));
        h.start();
        await new Promise((r) => setTimeout(r, 80));
        assert.ok(car.lit(23) && car.lit(24), 'both held');
        assert.strictEqual(h.state, 'holding');
        assert.strictEqual(st.get().kind, 'g05');
        assert.strictEqual(st.get().layout, 0);
        want = [];
        h.kick();
        await new Promise((r) => setTimeout(r, 80));
        assert.ok(!car.lit(23) && !car.lit(24), 'given back');
        assert.ok(car.sent.some((x) => x[0] === 0x10 && x[1] === 0x01), 'default session at the end');
        await h.stop();
        console.log('ok 1 hold and give back');
    }
    // 2. a 4-byte layout: found after NRC 13
    {
        const car = fakeBdc({ layoutLen: 4, twoByte: true }), st = store();
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => [30], store: st }, fast));
        h.start();
        await new Promise((r) => setTimeout(r, 80));
        assert.ok(car.lit(30), 'held with the 2-byte element layout');
        assert.strictEqual(st.get().layout, 1);
        await h.stop();
        assert.ok(!car.lit(30));
        console.log('ok 2 layout search');
    }
    // 3. watch finds the outputs that switch on
    {
        const car = fakeBdc(), st = store();
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => [], store: st, now: Date.now }, fast));
        h.start();
        setTimeout(() => { car.outs[41] = 1; car.outs[42] = 1; }, 30);
        const r = await h.watch(120);
        assert.ok(r.ok);
        assert.deepStrictEqual(r.seen.map((x) => x.n).sort(), [41, 42]);
        await h.stop();
        console.log('ok 3 watch');
    }
    // 4. test corrects an off-by-one numbering
    {
        const car = fakeBdc({ shift: 1 }), st = store();
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => [], store: st }, fast));
        h.start();
        const r = await h.test(45, 20);
        assert.ok(r.ok);
        assert.strictEqual(st.get().offset, -1, 'element = output - 1');
        assert.ok(!car.lit(45) && !car.lit(46), 'given back after the test');
        await h.stop();
        console.log('ok 4 test and offset');
    }
    // 5. refused for now while moving: keeps trying, holds when allowed
    {
        let moving = true;
        const car = fakeBdc({ refuse: (sid) => (sid === 0x2F && moving ? 0x22 : 0) }), st = store();
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => [23], store: st }, { sleep: fast.sleep }));
        h.start();
        await new Promise((r) => setTimeout(r, 60));
        assert.strictEqual(h.state, 'waiting');
        assert.strictEqual(h.bad.size, 0, 'not dropped');
        moving = false; h.kick();
        await new Promise((r) => setTimeout(r, 60));
        assert.ok(car.lit(23));
        await h.stop();
        console.log('ok 5 conditions not correct');
    }
    // 6. out of range 5 times: dropped
    {
        const car = fakeBdc({ refuse: (sid, d) => (sid === 0x2F && d[3] === 99 ? 0x31 : 0) }), st = store();
        const h = new LampHold(Object.assign({ diag: car.diag, log, want: () => [99, 23], store: st }, fast));
        h.start();
        await new Promise((r) => setTimeout(r, 5500));
        assert.ok(h.bad.has(99));
        assert.ok(car.lit(23));
        await h.stop();
        console.log('ok 6 hard refusal');
    }
    console.log('all passed');
})().catch((e) => { console.error(e); process.exit(1); });
