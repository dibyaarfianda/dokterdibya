'use strict';

/** @jest-environment node */

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../public');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const version = read('sw.js').match(/CACHE_VERSION = '([^']+)'/)[1];

// Pages that only show information: a patient who never closes the portal gets a new version here by herself.
const PAGES = ['patient-menu', 'album-usg', 'dokumen-medis', 'hasil-lab', 'riwayat-kunjungan', 'saldo-saya', 'antrian',
    'pregnancy-tracker', 'kesehatan-saya', 'jadwal-rs', 'info-terbaru', 'notifikasi', 'artikel', 'profil',
    'fertility-calendar', 'estimasi-biaya-kehamilan', 'tanya-dokter'];
// A reload here could lose a choice, a payment step, a code shown once, or a running timer.
const NEVER = ['booking-klinik', 'bayar-estimasi', 'siapkan-kunjungan', 'complete-profile', 'patient-intake',
    'contraction-timer', 'kick-counter', 'kartu-darurat', 'buat-gambar', 'jadwal-vitamin', 'ruang-cerita',
    'community-chat', 'pesan', 'paket-premium', 'konfirmasi-hadir'];

test.each(PAGES)('%s compares itself with the version of this release', (page) => {
    const tags = read(`${page}.html`).match(/\/scripts\/portal-fresh\.js\?v=[^"]+/g);
    // Another version here would make the page load itself again for nothing on every return.
    expect(tags).toEqual([`/scripts/portal-fresh.js?v=${version}`]);
});

test.each(NEVER)('%s never loads itself again', (page) => {
    expect(read(`${page}.html`)).not.toContain('portal-fresh.js');
});
