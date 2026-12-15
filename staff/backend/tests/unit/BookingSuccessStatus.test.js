const fs = require('fs');
const path = require('path');

// Booking success screen (public/booking-klinik.html): the status line follows the /book answer.
// A booking created 'confirmed' (same day after the clinic start, or a session without confirmation)
// must not tell the patient to press "Datang".
const root = path.resolve(__dirname, '../../../../');
const page = fs.readFileSync(path.join(root, 'public/booking-klinik.html'), 'utf8');

function extractFunction(src, name) {
    const start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`function ${name} not found`);
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i += 1) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
            depth -= 1;
            if (depth === 0) return src.slice(start, i + 1);
        }
    }
    throw new Error('unbalanced');
}

const bookingStatusHtml = new Function(`${extractFunction(page, 'bookingStatusHtml')}; return bookingStatusHtml;`)();
const policy = { noticeHtml: () => '<div class="booking-confirmation-notice">Pilih Datang sebelum klinik mulai</div>' };

test('confirmed booking: attendance already recorded, no policy notice, no "Datang" instruction', () => {
    const html = bookingStatusHtml({ status: 'confirmed' }, policy);
    expect(html).toContain('Kehadiran Anda sudah tercatat.');
    expect(html).not.toContain('Menunggu Konfirmasi');
    expect(html).not.toContain('booking-confirmation-notice');
    expect(html).not.toMatch(/Datang/);
});

test('pending booking: waiting status plus the policy notice', () => {
    const html = bookingStatusHtml({ status: 'pending_confirmation' }, policy);
    expect(html).toContain('Menunggu Konfirmasi');
    expect(html).toContain('booking-confirmation-notice');
    expect(html).not.toContain('Kehadiran Anda sudah tercatat.');
});

test('a missing status (older server) keeps the cautious waiting text', () => {
    expect(bookingStatusHtml({}, policy)).toContain('Menunggu Konfirmasi');
});

test('the success screen uses the helper instead of a fixed status line', () => {
    const submit = extractFunction(page, 'submitBooking');
    expect(submit).toContain('bookingStatusHtml(data, bookingPolicy)');
    expect(submit).not.toContain('Status: <strong>Menunggu Konfirmasi</strong>');
});
