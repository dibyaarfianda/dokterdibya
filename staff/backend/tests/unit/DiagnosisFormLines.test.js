'use strict';

// "Diagnosis Utama" keeps one line per item, as in the resume. The form used to join them,
// and "Simpan Diagnosis" then stored the joined text.

const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic/components/shared/diagnosis.js'), 'utf8');
const body = /sanitizeDiagnosisText\(value\) \{([\s\S]*?)\n    \},/.exec(source)[1];
const sanitize = new Function('value', body);

test('keeps the lines of the diagnosis', () => {
    expect(sanitize('G2 P1001 32+1 T/H\nLetak Sungsang\nBekas SC')).toBe('G2 P1001 32+1 T/H\nLetak Sungsang\nBekas SC');
    expect(sanitize('  G2   P1001 \r\n\r\n\r\n Letak\tKepala  ')).toBe('G2 P1001\n\nLetak Kepala');
});

test('still removes the ICD 10 prefix of imported text', () => {
    expect(sanitize('ICD 10 Tipe\nICD10 Anemia\nMual')).toBe('Anemia\nMual');
    expect(sanitize(null)).toBe('');
});
