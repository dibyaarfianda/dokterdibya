'use strict';

const crypto = require('crypto');
const http = require('http');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$';

/** LZString.compressToEncodedURIComponent. */
function compress(text) {
    const dictionary = new Map();
    const fresh = new Set();
    let word = '';
    let room = 2;
    let next = 3;
    let width = 2;
    let output = '';
    let value = 0;
    let position = 0;
    const bit = (b) => {
        value = (value << 1) | b;
        if (position === 5) { position = 0; output += ALPHABET[value]; value = 0; } else position += 1;
    };
    const number = (n, bits) => { for (let i = 0; i < bits; i += 1) { bit(n & 1); n >>= 1; } };
    const step = () => { room -= 1; if (room === 0) { room = 2 ** width; width += 1; } };
    const emit = () => {
        if (fresh.has(word)) {
            const code = word.charCodeAt(0);
            number(code < 256 ? 0 : 1, width);
            number(code, code < 256 ? 8 : 16);
            step();
            fresh.delete(word);
        } else number(dictionary.get(word), width);
        step();
    };
    for (const char of text.split('')) {
        if (!dictionary.has(char)) { dictionary.set(char, next); next += 1; fresh.add(char); }
        if (dictionary.has(word + char)) word += char;
        else { emit(); dictionary.set(word + char, next); next += 1; word = char; }
    }
    if (word) emit();
    number(2, width);
    for (;;) { value <<= 1; if (position === 5) { output += ALPHABET[value]; break; } position += 1; }
    return output;
}

const KEYS = { consId: '1234', secretKey: 'secret1234', userKey: 'uk' };

/** BPJS VClaim stand-in: `people` = { nik: { nama, tglLahir } }. Resolves to { base, asked, close }. */
function startBpjs(people) {
    const asked = [];
    const server = http.createServer((req, res) => {
        const send = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
        const time = req.headers['x-timestamp'];
        const signature = crypto.createHmac('sha256', KEYS.secretKey).update(`${KEYS.consId}&${time}`).digest('base64');
        if (req.headers.user_key !== KEYS.userKey) return send(403, { message: 'Authentication parameters missing' });
        if (req.headers['x-signature'] !== signature) return send(200, { metaData: { code: '401', message: 'Unauthorized' } });
        const nik = (req.url.match(/^\/Peserta\/nik\/(\d{16})\/tglSEP\/\d{4}-\d\d-\d\d$/) || [])[1];
        asked.push(nik);
        const person = people[nik];
        if (!person) return send(200, { metaData: { code: '201', message: 'No.Kartu Tidak Sesuai' }, response: null });
        if (person === 'broken') return send(200, { metaData: { code: '200', message: 'OK' }, response: 'AAAA' });
        const key = crypto.createHash('sha256').update(KEYS.consId + KEYS.secretKey + time).digest();
        const cipher = crypto.createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
        const body = compress(JSON.stringify({ peserta: { noKartu: '0001112223334', nik, ...person } }));
        return send(200, { metaData: { code: '200', message: 'OK' }, response: cipher.update(body, 'utf8', 'base64') + cipher.final('base64') });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({
            asked, keys: { ...KEYS, base: `http://127.0.0.1:${server.address().port}` }, close: () => server.close()
        }));
    });
}

module.exports = { compress, startBpjs };
