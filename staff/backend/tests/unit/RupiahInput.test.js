const R = require('../../../public/scripts/rupiah-input.js');
test('dots appear per thousand', () => {
  expect(R.formatDigits('5648')).toBe('5.648');
  expect(R.formatDigits('1250000')).toBe('1.250.000');
  expect(R.formatDigits('')).toBe('');
});
test('typing keeps digits only and never keeps a comma', () => {
  expect(R.applyTyped('5,7')).toEqual({ display: '57', value: 57, commaTyped: true });
  expect(R.applyTyped('5.648')).toEqual({ display: '5.648', value: 5648, commaTyped: false });
  expect(R.applyTyped('0056')).toEqual({ display: '56', value: 56, commaTyped: false });
  expect(R.applyTyped('123456789').display).toBe('12.345.678');
  expect(R.applyTyped('abc')).toEqual({ display: '', value: null, commaTyped: false });
});
test('paste with a comma or other characters is rejected whole', () => {
  expect(R.applyPaste('Rp 5.648')).toEqual({ ok: true, display: '5.648', value: 5648 });
  expect(R.applyPaste('5.647,90')).toEqual({ ok: false });
  expect(R.applyPaste('Rp 5.648,00')).toEqual({ ok: false });
  expect(R.applyPaste('-5648')).toEqual({ ok: false });
  expect(R.applyPaste('')).toEqual({ ok: false });
});
test('readback states unit price and total', () => {
  expect(R.readback(5648, 600, 'tablet')).toBe('Rp5.648 per tablet x 600 = Rp3.388.800');
  expect(R.readback(6, 600, 'tablet')).toBe('Rp6 per tablet x 600 = Rp3.600');
  expect(R.readback(5648, 0, '')).toBe('Rp5.648 per satuan');
  expect(R.readback(null, 600, 'tablet')).toBe('');
});
test('comma warning copy is exact', () => {
  expect(R.COMMA_WARNING).toBe('Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648.');
});
test('a paste longer than 8 digits is rejected, not cut', () => {
  expect(R.applyPaste('123.456.789')).toEqual({ ok: false });
});

// Minimal stand-ins: attach() only needs these members, so no DOM is required.
function setup() {
  const handlers = {};
  const input = {
    value: '',
    selectionStart: 0,
    addEventListener: (type, fn) => { handlers[type] = fn; },
    setSelectionRange(start) { this.selectionStart = start; },
  };
  const classes = new Set(['d-none']);
  const warningEl = {
    textContent: '',
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
  };
  const onChange = jest.fn();
  const field = R.attach(input, { warningEl, onChange });
  const fire = (type, extra = {}) => {
    const event = { preventDefault: jest.fn(), ...extra };
    handlers[type](event);
    return event;
  };
  // Simulate the browser editing the field, then firing `input`.
  const edit = (value, caret = value.length, inputType = 'insertText') => {
    input.value = value;
    input.selectionStart = caret;
    fire('input', { inputType });
  };
  const warned = () => !classes.has('d-none');
  return { input, warningEl, onChange, field, fire, edit, warned };
}

test('attach formats while typing and keeps the caret after the same digits', () => {
  const t = setup();
  t.edit('5648');
  expect(t.input.value).toBe('5.648');
  expect(t.input.selectionStart).toBe(5);
  t.edit('5.6948', 4); // typed 9 after the second digit
  expect(t.input.value).toBe('56.948');
  expect(t.input.selectionStart).toBe(4); // after "56.9"
  expect(t.field.getValue()).toBe(56948);
  expect(t.onChange).toHaveBeenLastCalledWith(56948);
});

test('attach ignores dropped leading zeros when placing the caret', () => {
  const t = setup();
  t.edit('5648');
  t.edit('05.648', 1);
  expect(t.input.value).toBe('5.648');
  expect(t.input.selectionStart).toBe(0);
});

test('attach refuses a comma from a mobile keyboard and every digit after it', () => {
  const t = setup();
  t.edit('5');
  t.onChange.mockClear();
  t.edit('5,');
  expect(t.input.value).toBe('5');
  expect(t.input.selectionStart).toBe(1);
  expect(t.warned()).toBe(true);
  expect(t.warningEl.textContent).toBe(R.COMMA_WARNING);
  t.edit('5a');
  t.edit('57');
  expect(t.input.value).toBe('5');
  expect(t.input.selectionStart).toBe(1);
  expect(t.field.getValue()).toBe(5);
  expect(t.warned()).toBe(true);
  expect(t.onChange).not.toHaveBeenCalled();
});

// Types one character at the end the way a desktop browser does: keydown, then input unless prevented.
function type(t, text) {
  for (const key of text) {
    if (!t.fire('keydown', { key }).preventDefault.mock.calls.length) t.edit(t.input.value + key);
  }
}

test.each([['5647,90', '5.647', 5647], ['5,65', '5', 5]])('typing %s stops at the comma', (text, shown, value) => {
  const t = setup();
  type(t, text);
  expect(t.input.value).toBe(shown);
  expect(t.field.getValue()).toBe(value);
  expect(t.warned()).toBe(true);
  expect(t.onChange).toHaveBeenLastCalledWith(value);
});

test('backspace after the comma clears the warning and digits are accepted again', () => {
  const t = setup();
  type(t, '56,4');
  t.edit('5', 1, 'deleteContentBackward');
  expect(t.warned()).toBe(false);
  expect(t.field.getValue()).toBe(5);
  type(t, '648');
  expect(t.input.value).toBe('5.648');
  expect(t.warned()).toBe(false);
});

test.each(['deleteContentForward', 'deleteByCut', 'deleteWordBackward'])('%s unblocks the field', (inputType) => {
  const t = setup();
  type(t, '56,');
  t.edit('', 0, inputType);
  expect(t.warned()).toBe(false);
  type(t, '7');
  expect(t.field.getValue()).toBe(7);
});

test('emptying the field without a delete also unblocks it', () => {
  const t = setup();
  type(t, '56,');
  t.edit('', 0, 'insertReplacementText');
  expect(t.warned()).toBe(false);
  type(t, '7');
  expect(t.field.getValue()).toBe(7);
});

test('setValue and a valid paste unblock; a bad paste does not', () => {
  const t = setup();
  const paste = (text) => t.fire('paste', { clipboardData: { getData: () => text } });
  type(t, '56,');
  paste('5,6');
  type(t, '7');
  expect(t.field.getValue()).toBe(56);
  expect(t.warned()).toBe(true);
  paste('6.000');
  type(t, '1');
  expect(t.field.getValue()).toBe(60001);
  type(t, ',');
  t.field.setValue(12);
  type(t, '3');
  expect(t.field.getValue()).toBe(123);
  expect(t.warned()).toBe(false);
});

test('a rejected digit typed in the middle leaves the caret where it was', () => {
  const t = setup();
  type(t, '5648,');
  t.edit('59.648', 2);
  expect(t.input.value).toBe('5.648');
  expect(t.input.selectionStart).toBe(1);
});

test('a comma on an empty field does not block digits, but its warning stays until a correction', () => {
  const t = setup();
  type(t, ',');
  expect(t.warned()).toBe(true);
  type(t, '5648');
  expect(t.field.getValue()).toBe(5648);
  expect(t.warned()).toBe(true);
  expect(t.field.hasCommaWarning()).toBe(true);
  t.edit('564', 3, 'deleteContentBackward');
  expect(t.warned()).toBe(false);
  expect(t.field.hasCommaWarning()).toBe(false);
});

test.each([['0,90', 90], [',5', 5]])('%s keeps the warning on the value %i', (text, value) => {
  const t = setup();
  type(t, text);
  expect(t.field.getValue()).toBe(value);
  expect(t.warned()).toBe(true);
  expect(t.field.hasCommaWarning()).toBe(true);
});

test('a comma that arrives in the input event on an empty field stays warned too', () => {
  const t = setup();
  t.edit(',');
  t.edit('5');
  expect(t.field.getValue()).toBe(5);
  expect(t.warned()).toBe(true);
});

test.each([
  ['a mobile backspace reported as composition', '5.64', 'insertCompositionText', 564],
  ['typing over a selection that shortens the value', '7', 'insertText', 7],
])('%s is a correction', (_name, raw, inputType, value) => {
  const t = setup();
  type(t, '5648,');
  t.edit(raw, raw.length, inputType);
  expect(t.field.getValue()).toBe(value);
  expect(t.warned()).toBe(false);
  expect(t.onChange).toHaveBeenLastCalledWith(value);
  type(t, '1');
  expect(t.field.getValue()).toBe(value * 10 + 1);
});

test('hasCommaWarning follows the warning through comma, bad paste and corrections', () => {
  const t = setup();
  const paste = (text) => t.fire('paste', { clipboardData: { getData: () => text } });
  expect(t.field.hasCommaWarning()).toBe(false);
  type(t, '56,');
  expect(t.field.hasCommaWarning()).toBe(true);
  t.field.setValue(56);
  expect(t.field.hasCommaWarning()).toBe(false);
  paste('5,6');
  expect(t.field.hasCommaWarning()).toBe(true);
  type(t, '7'); // a rejected paste changed nothing, so the next digit still clears it
  expect(t.field.hasCommaWarning()).toBe(false);
  type(t, ',');
  paste('6.000');
  expect(t.field.hasCommaWarning()).toBe(false);
});

test('attach blocks the comma key', () => {
  const t = setup();
  expect(t.fire('keydown', { key: '5' }).preventDefault).not.toHaveBeenCalled();
  expect(t.fire('keydown', { key: ',' }).preventDefault).toHaveBeenCalled();
  expect(t.warned()).toBe(true);
});

test('attach leaves the field alone on a bad paste and replaces it on a good one', () => {
  const t = setup();
  t.field.setValue(5648);
  const paste = (text) => t.fire('paste', { clipboardData: { getData: () => text } });
  expect(paste('5.647,90').preventDefault).toHaveBeenCalled();
  expect(t.input.value).toBe('5.648');
  expect(t.warned()).toBe(true);
  expect(t.onChange).not.toHaveBeenCalled();
  expect(paste('Rp 6.000').preventDefault).toHaveBeenCalled();
  expect(t.input.value).toBe('6.000');
  expect(t.input.selectionStart).toBe(5);
  expect(t.warned()).toBe(false);
  expect(t.onChange).toHaveBeenLastCalledWith(6000);
});

test('attach setValue shows whole rupiah only and clears the warning', () => {
  const t = setup();
  t.fire('keydown', { key: ',' });
  t.field.setValue(1250000);
  expect(t.input.value).toBe('1.250.000');
  expect(t.field.getValue()).toBe(1250000);
  expect(t.warned()).toBe(false);
  for (const bad of [null, 0, -1, 5.65, 100000000]) {
    t.field.setValue(bad);
    expect(t.input.value).toBe('');
    expect(t.field.getValue()).toBeNull();
  }
});

test('a paste with dots outside thousand positions is rejected whole', () => {
  for (const text of ['5648.00', '5.6', '56.48', '5..648', '5648.', '.5648', '1250.000']) {
    expect([text, R.applyPaste(text)]).toEqual([text, { ok: false }]);
  }
  expect(R.applyPaste('1.250.000')).toEqual({ ok: true, display: '1.250.000', value: 1250000 });
  expect(R.applyPaste('5648')).toEqual({ ok: true, display: '5.648', value: 5648 });
});
