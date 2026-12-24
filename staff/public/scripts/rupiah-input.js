// Price field rule: whole rupiah, thousand dots added automatically, never a comma.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.RupiahInput = api;
})(typeof window !== 'undefined' ? window : this, function () {
    'use strict';

    const MAX_DIGITS = 8;
    const COMMA_WARNING = 'Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648.';

    function formatDigits(digits) {
        return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    }

    function countDigits(text) {
        return text.replace(/\D/g, '').length;
    }

    function applyTyped(raw) {
        const digits = raw.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_DIGITS);
        return {
            display: formatDigits(digits),
            value: digits ? Number(digits) : null,
            commaTyped: raw.includes(',')
        };
    }

    // A paste is all or nothing: never cut or reinterpret a price someone copied.
    function applyPaste(text) {
        const rest = text.replace(/^\s*rp/i, '').replace(/\s/g, '');
        // Dots only as thousand separators: "5648.00" must not become 564800.
        if (!/^(\d+|\d{1,3}(\.\d{3})*)$/.test(rest)) return { ok: false };
        const digits = rest.replace(/\./g, '').replace(/^0+/, '');
        if (!digits || digits.length > MAX_DIGITS) return { ok: false };
        return { ok: true, display: formatDigits(digits), value: Number(digits) };
    }

    function readback(value, quantity, unit) {
        if (value === null) return '';
        const price = `Rp${formatDigits(String(value))} per ${unit || 'satuan'}`;
        if (!quantity) return price;
        return `${price} x ${quantity} = Rp${formatDigits(String(value * quantity))}`;
    }

    // Caret position right after the nth digit of a formatted value.
    function caretAfterDigits(display, count) {
        let position = 0;
        for (let seen = 0; seen < count && position < display.length; position++) {
            if (display[position] !== '.') seen++;
        }
        return position;
    }

    function attach(input, opts) {
        const { warningEl, onChange } = opts;
        let current = applyTyped(input.value);
        input.value = current.display;
        // After a comma, further digits are ignored until the value is corrected: "5647,90"
        // must not become 564790.
        let locked = false;
        // The comma warning outlives accepted digits ("0,90" is 90): only a correction clears it.
        let comma = false;
        let warned = false;

        function showWarning() {
            warned = true;
            warningEl.textContent = COMMA_WARNING;
            warningEl.classList.remove('d-none');
        }

        function hideWarning() {
            warned = false;
            warningEl.classList.add('d-none');
        }

        function refuseComma() {
            // An empty field has nothing to delete, so locking it would leave no way out.
            locked = current.value !== null;
            comma = true;
            showWarning();
        }

        function unlock() {
            locked = false;
            comma = false;
            hideWarning();
        }

        function setCaret(position) {
            input.setSelectionRange(position, position);
        }

        input.addEventListener('keydown', (event) => {
            if (event.key !== ',') return;
            event.preventDefault();
            refuseComma();
        });

        // Mobile keyboards may skip keydown, so a comma can still arrive here.
        input.addEventListener('input', (event) => {
            const raw = input.value;
            const beforeCaret = raw.slice(0, input.selectionStart).replace(/\D/g, '');
            const next = applyTyped(raw);
            // Some mobile keyboards report backspace as composition: fewer digits counts too.
            const corrected = String(event.inputType).startsWith('delete') || raw === ''
                || countDigits(raw) < countDigits(current.display);
            const refused = next.commaTyped || (locked && !corrected);

            if (refused) {
                // Digits the edit added are dropped again, so they must not move the caret.
                const added = Math.max(0, countDigits(raw) - countDigits(current.display));
                input.value = current.display;
                setCaret(caretAfterDigits(current.display, Math.max(0, beforeCaret.length - added)));
                if (next.commaTyped) refuseComma();
                return;
            }

            const leadingZeros = countDigits(raw) - countDigits(raw.replace(/^\D*(0\D*)+/, ''));
            const accepted = next.display !== current.display;
            current = next;
            input.value = next.display;
            setCaret(caretAfterDigits(next.display, Math.max(0, beforeCaret.length - leadingZeros)));
            if (corrected) unlock();
            else if (accepted && !comma) hideWarning(); // after a rejected paste
            onChange(next.value);
        });

        input.addEventListener('paste', (event) => {
            event.preventDefault();
            const pasted = applyPaste(event.clipboardData.getData('text'));
            if (!pasted.ok) {
                showWarning();
                return;
            }
            current = pasted;
            input.value = pasted.display;
            setCaret(pasted.display.length);
            unlock();
            onChange(pasted.value);
        });

        return {
            getValue: () => current.value,
            hasCommaWarning: () => warned,
            // Old fractional prices are not editable values: leave the field empty.
            setValue(n) {
                const valid = Number.isInteger(n) && n > 0 && String(n).length <= MAX_DIGITS;
                current = applyTyped(valid ? String(n) : '');
                input.value = current.display;
                unlock();
            }
        };
    }

    return { MAX_DIGITS, COMMA_WARNING, formatDigits, applyTyped, applyPaste, readback, attach };
});
