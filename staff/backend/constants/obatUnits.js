'use strict';

// Sediaan = satuan hitung 1 stok obat (bukan kemasan beli). Keputusan user 17 Des 2026.
// Daftar yang sama ada di staff/public/scripts/kelola-obat.js (dicek oleh ObatUnits.test.js).
const OBAT_UNITS = Object.freeze([
    'tablet', 'kaplet', 'kapsul', 'sachet', 'strip', 'botol', 'tube',
    'ampul', 'vial', 'kolf', 'ovula', 'suppositoria', 'patch', 'syringe', 'box', 'unit'
]);

const DEFAULT_OBAT_UNIT = 'unit';

// Kategori obat (keputusan user 17 Des 2026): "Obat-obatan" dan "Ampul & Vial" digabung jadi "Obat".
const OBAT_CATEGORIES = Object.freeze(['Obat', 'Alkes']);

function isObatUnit(value) {
    return typeof value === 'string' && OBAT_UNITS.includes(value);
}

module.exports = { OBAT_UNITS, DEFAULT_OBAT_UNIT, OBAT_CATEGORIES, isObatUnit };
