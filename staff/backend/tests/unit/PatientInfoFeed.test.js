'use strict';

const { mergeInfoFeed } = require('../../services/PatientInfoFeed');

describe('PatientInfoFeed.mergeInfoFeed', () => {
    const ann = {
        id: 35,
        type: 'announcement',
        source: 'announcement',
        title: 'Pembaruan Portal: Tagihan Lebih Cepat, Bisa Bayar dengan Saldo',
        message: 'Kami memperbarui portal (200 char)',
        full_message: 'Kami memperbarui portal (pesan lengkap yang panjang)',
        created_at: '2026-12-11T10:23:00.000Z'
    };
    const annNote = {
        id: 9001,
        type: 'announcement',
        source: 'notification',
        title: ann.title,
        message: 'Kami memperbarui portal (200 char)',
        is_read: 0,
        created_at: '2026-12-11T10:23:01.000Z'
    };
    const otherNote = {
        id: 9000,
        type: 'system',
        source: 'notification',
        title: 'Tagihan Klinik Privat dr. Dibya',
        message: '',
        is_read: 1,
        created_at: '2026-12-10T10:00:00.000Z'
    };

    test('an announcement already sent as a notification shows once, with the full message', () => {
        const items = mergeInfoFeed([annNote, otherNote], [ann], 3);
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({ id: 9001, source: 'notification', message: ann.full_message });
        expect(items[1]).toMatchObject({ id: 9000 });
        expect(items.some((item) => item.source === 'announcement')).toBe(false);
    });

    test('the second item is the next info, not a copy', () => {
        const older = { ...otherNote, id: 8999, created_at: '2026-12-09T10:00:00.000Z' };
        const items = mergeInfoFeed([annNote, otherNote, older], [ann], 2);
        expect(items.map((item) => item.id)).toEqual([9001, 9000]);
    });

    test('an announcement without a notification copy is kept, without full_message', () => {
        const items = mergeInfoFeed([otherNote], [ann], 3);
        expect(items[0]).toMatchObject({ id: 35, source: 'announcement', message: ann.message });
        expect(items[0]).not.toHaveProperty('full_message');
    });

    test('title match ignores case and surrounding spaces; other types never merge', () => {
        const sameTitleSystem = { ...annNote, id: 9002, type: 'system' };
        expect(mergeInfoFeed([sameTitleSystem], [ann], 5).map((item) => item.id)).toEqual([9002, 35]);

        const spaced = { ...annNote, title: '  ' + ann.title.toUpperCase() + ' ' };
        expect(mergeInfoFeed([spaced], [ann], 5).map((item) => item.id)).toEqual([9001]);
    });
});
