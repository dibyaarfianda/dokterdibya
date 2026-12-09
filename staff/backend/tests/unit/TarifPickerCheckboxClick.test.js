const fs = require('fs');
const path = require('path');

// "Pilih Tarif": the visible box is the checkbox label. The card's own click handler must not toggle
// when the label or the input was clicked (the browser already toggles), or the click undoes itself.
describe('Pilih Tarif checkbox click', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic/utils/planning-helpers.js'), 'utf8');

    test('card handler skips clicks on the label or the checkbox', () => {
        expect(source).toContain("if (!e.target.closest('label, input')) {");
        expect(source).not.toContain("if (e.target.type !== 'checkbox') {");
    });
});
