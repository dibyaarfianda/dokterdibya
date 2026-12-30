// BPJS VClaim: data peserta menurut NIK. Hanya membaca. NIK, key, dan data peserta tidak pernah dicetak.
'use strict';

const crypto = require('crypto');

const DEFAULT_BASE = 'https://apijkn.bpjs-kesehatan.go.id/vclaim-rest';

// ---- LZString.decompressFromEncodedURIComponent ---------------------------------------------------------
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$';
function decompress(input) {
    const text = input.replace(/ /g, '+');
    let index = 0;
    let mask = 32;
    let value = ALPHABET.indexOf(text[index++]);
    const read = (bits) => {
        let result = 0;
        for (let i = 0; i < bits; i += 1) {
            if (value & mask) result |= 1 << i;
            mask >>= 1;
            if (mask === 0) { mask = 32; value = index < text.length ? ALPHABET.indexOf(text[index]) : 0; index += 1; }
        }
        return result;
    };
    const words = [null, null, null];
    let width = 3;
    let room = 4;
    const literal = (code) => String.fromCharCode(read(code === 0 ? 8 : 16));
    const first = read(2);
    if (first === 2) return '';
    let previous = literal(first);
    words.push(previous);
    let output = previous;
    while (index <= text.length + 1) {
        let code = read(width);
        if (code === 2) return output;
        if (code < 2) { words.push(literal(code)); code = words.length - 1; room -= 1; }
        if (room === 0) { room = 2 ** width; width += 1; }
        let entry;
        if (words[code]) entry = words[code];
        else if (code === words.length) entry = previous + previous[0];
        else throw new Error('format');
        output += entry;
        words.push(previous + entry[0]);
        room -= 1;
        previous = entry;
        if (room === 0) { room = 2 ** width; width += 1; }
    }
    throw new Error('format');
}

function decrypt(encrypted, secret) {
    const key = crypto.createHash('sha256').update(secret).digest();
    const cipher = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    return JSON.parse(decompress(cipher.update(encrypted, 'base64', 'utf8') + cipher.final('utf8')));
}

/** Pesan BPJS tanpa angka panjang (NIK atau nomor kartu). */
const clean = (message) => String(message || '').replace(/\d{5,}/g, '***').slice(0, 120);

/** -> { code, note, person } ; without code: BPJS was not reached or refused the keys (httpStatus). */
async function lookup({ consId, secretKey, userKey, base = DEFAULT_BASE }, nik) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secretKey).update(`${consId}&${timestamp}`).digest('base64');
    const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // WIB
    let response;
    try {
        response = await fetch(`${base}/Peserta/nik/${nik}/tglSEP/${today}`, {
            headers: {
                'X-cons-id': consId, 'X-timestamp': timestamp, 'X-signature': signature, user_key: userKey,
                'Content-Type': 'application/json; charset=utf-8'
            },
            signal: AbortSignal.timeout(30000)
        });
    } catch (_error) {
        return { note: 'tidak tersambung' };
    }
    const body = await response.text();
    let json = null;
    try { json = JSON.parse(body); } catch (_error) { /* bukan JSON */ }
    const meta = json && (json.metaData || json.metadata);
    if (!meta) return { httpStatus: response.status, note: `HTTP ${response.status} ${clean(json ? json.message : '')}`.trim() };
    const result = { code: String(meta.code), note: `kode ${meta.code} ${clean(meta.message)}`.trim() };
    if (result.code !== '200') return result;
    try {
        const data = typeof json.response === 'string' ? decrypt(json.response, consId + secretKey + timestamp) : json.response;
        result.person = data.peserta || data;
    } catch (_error) { /* dilaporkan di bawah */ }
    return result;
}

module.exports = { DEFAULT_BASE, clean, decompress, lookup };
