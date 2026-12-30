// Pencocokan NIK pasien Sisiwanita dengan BPJS, dijalankan di komputer RSIA Melinda.
//   node nik-check.js setup   mengisi key BPJS (sekali saja), lalu mengujinya
//   node nik-check.js         menjalankan layanan
// Key BPJS hanya ada di settings.json di komputer ini. Yang dikembalikan ke Sisiwanita hanya
// match / mismatch / not_found / error. NIK dan nama tidak pernah dicetak atau disimpan.
'use strict';

const fs = require('fs');
const path = require('path');
const { lookup } = require('./bpjs-vclaim');
const { outcomeOf } = require('./compare');

const FILE = process.env.NIK_CHECK_SETTINGS || path.join(__dirname, 'settings.json');
const POLL_MS = 60 * 1000;
const GAP_MS = 2000;
const KEY_REFUSED_PAUSE_MS = 60 * 60 * 1000;
const DAILY_LIMIT = 300;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const wib = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString();
const say = (text) => console.log(`${wib().slice(0, 19).replace('T', ' ')} ${text}`);

function readSettings() {
    try {
        return JSON.parse(fs.readFileSync(FILE, 'utf8'));
    } catch (_error) {
        return {};
    }
}

async function portal(settings, action, body = {}) {
    const response = await fetch(`${settings.portalUrl}/api/nik-check/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Nik-Check-Secret': settings.portalSecret },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`Sisiwanita menjawab HTTP ${response.status}`);
    return response.json();
}

/** BPJS menolak key, bukan menolak NIK: berhenti dulu supaya akses Melinda tidak terkunci. */
const keysRefused = (found) => ['401', '403'].includes(String(found.code || found.httpStatus || ''));

/** Satu putaran -> { counts, pauseMs }. */
async function runOnce(settings, state, { gapMs = GAP_MS } = {}) {
    const counts = {};
    const day = wib().slice(0, 10);
    if (state.day !== day) { state.day = day; state.used = 0; }
    if (state.used >= DAILY_LIMIT) return { counts, pauseMs: POLL_MS };
    const { items } = await portal(settings, 'claim');
    let stopped = null;
    for (const item of items) {
        let outcome = 'error';
        if (!stopped) {
            if (state.used > 0) await sleep(gapMs);
            state.used += 1;
            const found = await lookup(settings.bpjs, item.nik);
            outcome = outcomeOf(item, found);
            if (outcome === 'error') say(`BPJS: ${found.note}${found.code === '200' ? ', isi jawaban tidak terbaca' : ''}`);
            if (keysRefused(found)) stopped = 'key';
            else if (!found.code) stopped = 'jaringan';
        }
        counts[outcome] = (counts[outcome] || 0) + 1;
        await portal(settings, 'result', { ref: item.ref, outcome });
    }
    if (stopped === 'key') say('Key BPJS ditolak. Dicoba lagi satu jam lagi. Periksa key dengan: node nik-check.js setup');
    return { counts, pauseMs: stopped === 'key' ? KEY_REFUSED_PAUSE_MS : POLL_MS };
}

async function setup() {
    const { ask, quit, startInput } = require('./prompt');
    const settings = readSettings();
    startInput();
    if (!settings.portalUrl) settings.portalUrl = 'https://sisiwanita.id';
    if (!settings.portalSecret) settings.portalSecret = await ask('Rahasia Sisiwanita (tampil bintang)', true);
    settings.bpjs = {
        consId: await ask('Cons ID (tampil bintang)', true),
        secretKey: await ask('Secret Key (tampil bintang)', true),
        userKey: await ask('User Key VClaim (tampil bintang)', true)
    };
    const found = await lookup(settings.bpjs, '9999995005950001'); // NIK karangan: wilayah 999999 tidak ada
    if (keysRefused(found) || !found.code) {
        console.log(`Key BPJS belum bisa dipakai (${found.note}). Tidak ada yang disimpan.`);
        quit(1);
    }
    fs.writeFileSync(FILE, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    console.log('Key BPJS diterima dan disimpan di settings.json. Jalankan layanan dengan: node nik-check.js');
    quit(0);
}

async function serve() {
    const settings = readSettings();
    if (!settings.portalUrl || !settings.portalSecret || !settings.bpjs) {
        console.log('Belum diatur. Jalankan dulu: node nik-check.js setup');
        process.exit(1);
    }
    say('Layanan cek NIK berjalan.');
    const state = {};
    let silent = false;
    for (;;) {
        let pauseMs = POLL_MS;
        try {
            const done = await runOnce(settings, state);
            pauseMs = done.pauseMs;
            if (Object.keys(done.counts).length) say(`Selesai: ${JSON.stringify(done.counts)}`);
            if (silent) say('Tersambung lagi.');
            silent = false;
        } catch (error) {
            if (!silent) say(`Belum tersambung: ${error.message}. Dicoba lagi tiap menit.`);
            silent = true;
        }
        await sleep(pauseMs);
    }
}

if (require.main === module) (process.argv[2] === 'setup' ? setup() : serve());
module.exports = { DAILY_LIMIT, runOnce };
