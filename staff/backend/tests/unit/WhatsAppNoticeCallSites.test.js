'use strict';

const fs = require('fs');
const path = require('path');

const read = rel => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

describe('WhatsApp notice call sites (source checks)', () => {
    test('cancel-date notifies jadwal_batal inside the loop; force-cancel does not', () => {
        const src = read('routes/booking-settings.js');
        const cancelDate = src.slice(src.indexOf("router.post('/cancel-date'"));
        const forceStart = src.indexOf("router.post('/force-cancel/:id'");
        const forceCancel = src.slice(forceStart, src.indexOf("router.post('/cancel-date'"));
        expect(cancelDate).toContain("purpose: 'jadwal_batal'");
        expect(cancelDate).toContain("refType: 'sunday_appointment'");
        expect(cancelDate).toContain('values: { tanggal: formattedDate }');
        const loop = cancelDate.slice(cancelDate.indexOf('for (const booking of bookings)'));
        expect(loop.indexOf('jadwal_batal')).toBeGreaterThan(loop.indexOf('createPatientNotification'));
        expect(forceCancel).not.toContain('jadwal_batal');
    });

    test('runKonfirmasiHadir is called once, inside the 18:00 callback only', () => {
        const src = read('services/appointmentScheduler.js');
        expect(src.match(/runKonfirmasiHadir\(/g)).toHaveLength(1);
        const at18 = src.indexOf("cron.schedule('0 18 * * *'");
        const at7 = src.indexOf("cron.schedule('0 7 * * *'");
        const call = src.indexOf('runKonfirmasiHadir(');
        expect(call).toBeGreaterThan(at18);
        expect(call).toBeLessThan(at7);
    });
});
