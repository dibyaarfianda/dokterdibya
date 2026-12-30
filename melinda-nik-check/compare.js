// Aturan cocok: tanggal lahir sama, dan nama sama setelah gelar, sapaan, dan tanda baca dibuang.
'use strict';

const TITLES = new Set(['NY', 'NN', 'TN', 'AN', 'BY', 'SDR', 'SDRI', 'DR', 'DRG', 'DRA', 'DRS', 'IR', 'PROF', 'H', 'HJ', 'APT', 'NERS']);

/** "dr. Hj. Siti Nur'aini, Sp.OG" -> ['SITI', 'NURAINI'] ; gelar belakang ditulis setelah koma. */
function nameWords(name, keepTitles) {
    const words = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
        .split(',')[0].replace(/['’`]/g, '').replace(/[^A-Z]+/g, ' ').trim().split(' ').filter(Boolean);
    while (!keepTitles && words.length > 1 && TITLES.has(words[0])) words.shift();
    return words;
}

/** Sama persis, atau semua kata nama yang lebih pendek (minimal 2) ada di nama yang lebih panjang. */
function sameWords(first, second) {
    if (!first.length || !second.length) return false;
    if (first.join('') === second.join('')) return true;
    const [short, long] = first.length <= second.length ? [first, [...second]] : [second, [...first]];
    if (short.length < 2) return false;
    return short.every((word) => {
        const at = long.indexOf(word);
        if (at < 0) return false;
        long.splice(at, 1);
        return true;
    });
}

/** Dengan dan tanpa sapaan: "An. Nisa" adalah anak bernama Nisa, "An Nisa" juga sebuah nama. */
const sameName = (a, b) => [false, true].some((x) => [false, true].some((y) => sameWords(nameWords(a, x), nameWords(b, y))));

/** Kode 201 dipakai BPJS untuk "tidak ditemukan"; pesan lain dianggap gangguan dan ditanyakan lagi.
 *  `found` = jawaban lookup() -> 'match' | 'mismatch' | 'not_found' | 'error' */
function outcomeOf(item, found) {
    if (found.code === '201' && /tidak (sesuai|ditemukan|terdaftar|ada)/i.test(found.note || '')) return 'not_found';
    const person = found.code === '200' ? found.person : null;
    if (!person || !person.nama || !person.tglLahir || String(person.nik) !== item.nik) return 'error';
    const sameBirth = String(person.tglLahir).slice(0, 10) === item.birth_date;
    return sameBirth && sameName(person.nama, item.name) ? 'match' : 'mismatch';
}

module.exports = { nameWords, outcomeOf, sameName };
