// Uji akses BPJS VClaim untuk mengecek NIK. Dijalankan sendiri oleh pemegang key, dengan NIK miliknya:
//   node staff/backend/scripts/bpjs-nik-probe.js
// Hanya membaca data peserta. Key dan NIK diketik di layar, tidak ditampilkan, tidak disimpan, dan hanya
// dikirim ke BPJS. Yang dicetak hanya "sama/berbeda" dan kode jawaban, tidak pernah data pesertanya.
'use strict';

const crypto = require('crypto');

const BASE = process.argv[2] || 'https://apijkn.bpjs-kesehatan.go.id/vclaim-rest';
const FAKE_NIK = '9999995005950001'; // wilayah 999999 tidak ada

// ---- input: rahasia tampil sebagai bintang -------------------------------------------------------------
const queue = [];
let wake = null;
let ended = false;
const notify = () => { if (wake) { wake(); wake = null; } };
function startInput() {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (text) => { queue.push(...text.replace(/\x1b\[20[01]~/g, '').replace(/\r\n/g, '\n')); notify(); });
    process.stdin.on('end', () => { ended = true; notify(); });
}
function quit(code) {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.exit(code);
}
async function ask(label, secret = false) {
    process.stdout.write(`${label}: `);
    let value = '';
    for (;;) {
        while (!queue.length) {
            if (ended) return value.trim();
            await new Promise((resolve) => { wake = resolve; });
        }
        const char = queue.shift();
        if (char === '\u0003') { process.stdout.write('\n'); quit(1); }
        if (char === '\n' || char === '\r') { process.stdout.write('\n'); return value.trim(); }
        if (char === '\u007f' || char === '\b') {
            if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); }
        } else if (char >= ' ') {
            value += char;
            process.stdout.write(secret ? '*' : char);
        }
    }
}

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
const nameKey = (name) => String(name || '').toUpperCase().replace(/[^A-Z]/g, '');

async function lookup({ consId, secretKey, userKey }, nik) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secretKey).update(`${consId}&${timestamp}`).digest('base64');
    const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // WIB
    let response;
    try {
        response = await fetch(`${BASE}/Peserta/nik/${nik}/tglSEP/${today}`, {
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
    if (!meta) return { note: `HTTP ${response.status} ${clean(json ? json.message : '')}`.trim() };
    const result = { code: String(meta.code), note: `kode ${meta.code} ${clean(meta.message)}`.trim() };
    if (result.code !== '200') return result;
    try {
        const data = typeof json.response === 'string' ? decrypt(json.response, consId + secretKey + timestamp) : json.response;
        result.person = data.peserta || data;
    } catch (_error) { /* dilaporkan di bawah */ }
    return result;
}

async function main() {
    startInput();
    const keys = {
        consId: await ask('Cons ID (tampil bintang)', true),
        secretKey: await ask('Secret Key (tampil bintang)', true),
        userKey: await ask('User Key VClaim (tampil bintang)', true)
    };
    const nik = (await ask('NIK Anda sendiri (tampil bintang)', true)).replace(/[\s.]/g, '');
    const name = await ask('Nama sesuai KTP, tanpa gelar');
    const birth = await ask('Tanggal lahir (TTTT-BB-HH, contoh 1980-05-17)');
    if (!/^\d{16}$/.test(nik)) { console.log('NIK harus 16 angka.'); quit(1); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birth)) { console.log('Tanggal lahir harus ditulis seperti 1980-05-17.'); quit(1); }

    console.log('');
    const own = await lookup(keys, nik);
    if (!own.code) { console.log(`1. Key BPJS      : DITOLAK (${own.note})`); quit(1); }
    console.log(`1. Jawaban BPJS  : ${own.note}`);
    if (own.code === '200') {
        const person = own.person;
        const same = (ok) => (ok ? 'SAMA' : 'BERBEDA');
        if (!person || !person.nama) {
            console.log('2. Isi jawaban   : TIDAK TERBACA');
        } else {
            console.log(`2. Nama          : ${same(nameKey(person.nama) === nameKey(name))}`);
            console.log(`3. Tanggal lahir : ${person.tglLahir ? same(String(person.tglLahir).slice(0, 10) === birth) : 'TIDAK ADA DI JAWABAN'}`);
            console.log(`4. NIK           : ${person.nik ? same(String(person.nik) === nik) : 'TIDAK ADA DI JAWABAN'}`);
        }
    }
    console.log(`5. NIK karangan  : ${(await lookup(keys, FAKE_NIK)).note}   (diharapkan tidak ditemukan)`);
    console.log('\nKirimkan baris bernomor di atas ke Claude. Tidak ada key atau NIK di dalamnya.');
    quit(0);
}

if (require.main === module) main();
module.exports = { decompress };
