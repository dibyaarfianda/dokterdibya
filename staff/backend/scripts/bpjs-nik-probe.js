// Uji akses BPJS VClaim untuk mengecek NIK. Dijalankan sendiri oleh pemegang key, dengan NIK miliknya:
//   node staff/backend/scripts/bpjs-nik-probe.js
// Hanya membaca data peserta. Key dan NIK diketik di layar, tidak ditampilkan, tidak disimpan, dan hanya
// dikirim ke BPJS. Yang dicetak hanya "sama/berbeda" dan kode jawaban, tidak pernah data pesertanya.
'use strict';

const { lookup } = require('../../../melinda-nik-check/bpjs-vclaim');
const { ask, quit, startInput } = require('../../../melinda-nik-check/prompt');

const FAKE_NIK = '9999995005950001'; // wilayah 999999 tidak ada
const nameKey = (name) => String(name || '').toUpperCase().replace(/[^A-Z]/g, '');

async function main() {
    startInput();
    const keys = {
        consId: await ask('Cons ID (tampil bintang)', true),
        secretKey: await ask('Secret Key (tampil bintang)', true),
        userKey: await ask('User Key VClaim (tampil bintang)', true),
        base: process.argv[2]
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

main();
