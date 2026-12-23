'use strict';
/**
 * fzd.js - the roof module's (FZD, 0x56) own status of the sliding roof and the blind, decoded. READ ONLY.
 *
 * Source: the public EDIABAS description of the G11-family roof module (FZD_G11, Delphi; the user's SVT shows
 * FZD2 with GK_DELPHI software and G05/G11 coding sets). Until a car confirms it, decode() checks the length and
 * the enumerations of every reply and says "format necunoscut" instead of guessing.
 *
 *   22 D196  SHD_BEWEGUNG   sliding roof (glass)          } same 24-byte layout, big-endian:
 *   22 D1BA  ESH_BEWEGUNG   electric sliding headliner    }   0 INIT  1 BEWEGUNG  2 POSITION  3-4 HALL  5-6 HALL_MIN
 *                           (the blind)                   }   7-8 HALL_MAX  9-10 MM  11-12 MM_MIN  13-14 MM_MAX
 *                                                              15 PROZENT (0 open .. 100 closed)  16 LAGE  17 TUER
 *                                                              18 FREIGABE  19 PANIK  20-23 reserve
 *   22 D192  SHD_ESH_TASTER the roof switch: what it asks for right now (0 none, 1 open, 2 close, 3/4 toll, 5 tilt)
 */

const DID = { glass: 0xD196, blind: 0xD1BA, switch: 0xD192 };
const LEN = 24;

const MOVE = { 0x00: 'sta', 0x01: 'se deschide', 0x02: 'reversare', 0x03: 'reversare urgenta', 0x04: 'se inchide',
    0x05: 'se inchide (urgenta)', 0x06: 'se inchide (panica)', 0x07: 'invatare', 0x08: 'se inclina' };
const POS = { 0x00: 'in miscare', 0x01: 'inchisa', 0x02: 'deschisa', 0x03: 'intermediara', 0x07: 'inclinata',
    0x08: 'pozitie confort', 0x09: 'anti-vibratii', 0x0A: 'pozitie crash', 0xA0: 'demontare', 0xA1: 'service A', 0xA2: 'service B' };
const LAGE = { 0x01: 'inclinare', 0x02: 'glisare' };
const SWITCH = { 0x00: '-', 0x01: 'deschide', 0x02: 'inchide', 0x03: 'deschide (pas)', 0x04: 'inchide (pas)', 0x05: 'inclina' };
const NORMED = new Set([0x01, 0x03, 0x05, 0x07]);

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const s16 = (b, i) => { const v = u16(b, i); return v & 0x8000 ? v - 0x10000 : v; };
const hex = (b) => (b || []).map((x) => (x < 16 ? '0' : '') + x.toString(16).toUpperCase()).join(' ');

/**
 * One element's reply (the whole UDS answer, 62 D1 96 ...). Returns
 *   { ok: true, open: 0..1, moving: 'open'|'close'|'tilt'|null, tilt, normed, pct, mm, mmMax, posText, moveText, raw }
 *   { ok: false, why, raw }     no answer, a negative answer, or a layout that is not the one above
 */
function decode(reply, did) {
    if (!reply || !reply.length) return { ok: false, why: 'niciun raspuns', raw: '' };
    if (reply[0] === 0x7F) return { ok: false, why: 'refuzat (NRC ' + hex([reply[2]]) + ')', raw: hex(reply) };
    if (reply[0] !== 0x62 || u16(reply, 1) !== did) return { ok: false, why: 'raspuns neasteptat', raw: hex(reply) };
    const b = reply.slice(3);
    if (b.length !== LEN) return { ok: false, why: 'format necunoscut (' + b.length + ' octeti, astept ' + LEN + ')', raw: hex(reply) };
    const init = b[0], move = b[1], pos = b[2], pct = b[15], lage = b[16];
    if (!(move in MOVE) || !(pos in POS) || pct > 100) {
        return { ok: false, why: 'valori neasteptate (miscare ' + move + ', pozitie ' + pos + ', ' + pct + '%)', raw: hex(reply) };
    }
    // how far open: the module's own end positions first, then the travel in mm (the percent byte is not reliable
    // at the closed end: a car reported 0 % = "open" with the glass closed at 1/497 mm)
    const mm = s16(b, 9), mmMax = s16(b, 13);
    const open = pos === 0x01 ? 0 : pos === 0x02 ? 1
        : mmMax > 0 ? Math.max(0, Math.min(1, mm / mmMax)) : (100 - pct) / 100;
    const moving = move === 0x01 ? 'open' : (move >= 0x04 && move <= 0x06) ? 'close' : move === 0x08 ? 'tilt' : null;
    const tilt = pos === 0x07 || (lage === 0x01 && pos !== 0x01);
    return {
        ok: true, open, pct, moving, tilt, comfort: pos === 0x08, normed: NORMED.has(init),
        hall: u16(b, 3), mm, mmMax,
        posText: POS[pos], moveText: MOVE[move], lageText: LAGE[lage] || '-', raw: hex(reply),
    };
}

/** The roof switch reply (62 D1 92 <shd/esh> <aed> ...): what the switch asks for, or null. */
function decodeSwitch(reply) {
    if (!reply || reply[0] !== 0x62 || u16(reply, 1) !== DID.switch || reply.length < 4) return null;
    return SWITCH[reply[3]] || ('cod ' + hex([reply[3]]));
}

/** A short line for the screen: "deschisa 100% · 0/xxx mm · sta" */
function line(d) {
    if (!d) return 'se citeste...';
    if (!d.ok) return d.why;
    return d.posText + ' · ' + Math.round(d.open * 100) + '% deschis · ' + d.mm + '/' + d.mmMax + ' mm · ' + d.moveText + (d.normed ? '' : ' · NENORMAT');
}

module.exports = { DID, LEN, decode, decodeSwitch, line, hex };
