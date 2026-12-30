// Aturan cocok: tanggal lahir sama, dan nama sama setelah gelar, sapaan, dan tanda baca dibuang.
'use strict';

const TITLES = new Set(['NY', 'NN', 'TN', 'AN', 'BY', 'SDR', 'SDRI', 'DR', 'DRG', 'DRA', 'DRS', 'IR', 'PROF', 'H', 'HJ', 'APT', 'NERS']);

/** "dr. Hj. Siti Nur'aini, Sp.OG" -> ['SITI', 'NURAINI'] ; gelar belakang ditulis setelah koma. */
function nameWords(name) {
    const words = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
        .split(',')[0].replace(/['’`]/g, '').replace(/[^A-Z]+/g, ' ').trim().split(' ').filter(Boolean);
    while (words.length > 1 && TITLES.has(words[0])) words.shift();
    return words;
}

/** Sama persis, atau semua kata nama yang lebih pendek (minimal 2) ada di nama yang lebih panjang. */
function sameName(a, b) {
    const first = nameWords(a);
    const second = nameWords(b);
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

/** `found` = jawaban lookup() -> 'match' | 'mismatch' | 'not_found' | 'error' */
function outcomeOf(item, found) {
    if (found.code === '201') return 'not_found';
    const person = found.code === '200' ? found.person : null;
    if (!person || !person.nama || !person.tglLahir || String(person.nik) !== item.nik) return 'error';
    const sameBirth = String(person.tglLahir).slice(0, 10) === item.birth_date;
    return sameBirth && sameName(person.nama, item.name) ? 'match' : 'mismatch';
}

module.exports = { nameWords, outcomeOf, sameName };
