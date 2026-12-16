'use strict';

const zlib = require('zlib');
const sharp = require('sharp');
const { createFakeConnection } = require('../helpers/fakeConnection');

let mockConnection;

jest.mock('../../db', () => ({
    getConnection: (...args) => require('../helpers/fakeConnection').createFakePool(mockConnection).getConnection(...args),
    query: (...args) => mockConnection.query(...args)
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const logger = require('../../utils/logger');
const Photos = require('../../services/StockOpnamePhotoService');
const C = require('../../constants/stockOpname');

const STAFF = { id: 'U1', name: 'Staf Uji', isDoctor: false };
const DOCTOR = { id: 'D1', name: 'dr. Uji', isDoctor: true };
const UNREADABLE = 'Foto tidak dapat dibaca. Ambil ulang fotonya.';
const STORAGE_DOWN = 'Penyimpanan foto sedang bermasalah. Coba lagi.';
const KEY_RE = /^stock-opname-photos\/12\/100-[0-9a-f]{16}\.webp$/;

function expectError(promise, statusCode, message) {
    return promise.then(
        () => { throw new Error('expected rejection'); },
        (error) => {
            expect(error.statusCode).toBe(statusCode);
            if (message) expect(error.message).toBe(message);
        }
    );
}

function memoryStorage(overrides = {}) {
    const objects = new Map();
    const storage = {
        objects,
        isR2Configured: jest.fn(() => true),
        uploadBuffer: jest.fn(async (key, buffer, mimeType) => { objects.set(key, { buffer, mimeType }); return { success: true, key }; }),
        getFileBuffer: jest.fn(async (key) => {
            if (!objects.has(key)) throw new Error('NoSuchKey');
            return objects.get(key).buffer;
        }),
        deleteFile: jest.fn(async (key) => { objects.delete(key); return { success: true }; }),
        ...overrides
    };
    return storage;
}

function setup(handlers) {
    const fake = createFakeConnection(handlers);
    mockConnection = fake.connection;
    return fake;
}

let jpeg;
let small;
beforeAll(async () => {
    // A phone-sized photo, rotated by EXIF, with a camera make and a GPS position.
    jpeg = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 200, g: 100, b: 50 } } })
        .jpeg({ quality: 80 })
        .withExif({ IFD0: { Make: 'TestCam' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '7/1 49/1 0/1' } })
        .withMetadata({ orientation: 6 })
        .toBuffer();
    small = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
});

afterEach(() => Photos.setStorage(null));

// A PNG that claims 30000 x 30000 pixels (900 MP) but holds almost no data.
function crc32(buf) {
    let crc = 0xffffffff;
    for (const byte of buf) {
        crc ^= byte;
        for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function hugePng() {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(30000, 0);
    ihdr.writeUInt32BE(30000, 4);
    ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(Buffer.alloc(30001))),
        chunk('IEND', Buffer.alloc(0))
    ]);
}

describe('constants', () => {
    test('photo limits', () => {
        expect(C.PHOTO_MAX_BYTES).toBe(15 * 1024 * 1024);
        expect(C.PHOTO_MAX_PER_ITEM).toBe(3);
        expect(C.PHOTO_LONG_SIDE).toBe(1280);
        expect(C.PHOTO_QUALITY).toBe(70);
        expect(C.PHOTO_RETENTION_MONTHS).toBe(6);
        expect(C.PHOTO_FOLDER).toBe('stock-opname-photos');
    });
});

describe('compressPhoto', () => {
    test('a 4000x3000 JPEG with EXIF orientation and GPS becomes an upright WebP of at most 1280 px without metadata', async () => {
        const input = await sharp(jpeg).metadata();
        expect(input.orientation).toBe(6);
        expect(input.exif.toString('latin1')).toContain('TestCam');

        const out = await Photos.compressPhoto(jpeg);
        const meta = await sharp(out.buffer).metadata();
        expect(meta.format).toBe('webp');
        // orientation 6 = rotate 90 degrees: the stored image is portrait
        expect([out.width, out.height]).toEqual([960, 1280]);
        expect([meta.width, meta.height]).toEqual([960, 1280]);
        expect(out.bytes).toBe(out.buffer.length);
        expect(meta.exif).toBeUndefined();
        expect(meta.orientation).toBeUndefined();
        expect(meta.icc).toBeUndefined();
        expect(out.buffer.toString('latin1')).not.toContain('TestCam');
        expect(out.buffer.length).toBeLessThan(jpeg.length);
    });

    test('a small image is never enlarged', async () => {
        const out = await Photos.compressPhoto(small);
        expect([out.width, out.height]).toEqual([300, 200]);
        expect((await sharp(out.buffer).metadata()).format).toBe('webp');
    });

    test('text, empty, a GIF and a huge-dimension image are refused with the same text', async () => {
        const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer();
        for (const bad of [Buffer.from('bukan foto, hanya teks'), Buffer.alloc(0), undefined, gif, hugePng()]) {
            await expectError(Photos.compressPhoto(bad), 400, UNREADABLE);
        }
    });
});

const OPEN = { id: 12, status: 'open', doctor_only: 0 };

function addHandlers({ session = OPEN, item = { id: 100 }, precount = 0, lockedCount = precount, insert } = {}) {
    return [
        [/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[session]]],
        [/FROM stock_opname_sessions WHERE id = \?/, [[session]]],
        [/FROM stock_opname_items WHERE id = \? AND session_id = \? FOR UPDATE/, [item ? [item] : []]],
        [/FROM stock_opname_items WHERE id = \? AND session_id = \?/, [item ? [item] : []]],
        [/SELECT id FROM stock_opname_item_photos WHERE item_id = \? FOR UPDATE/, [Array.from({ length: lockedCount }, (_, i) => ({ id: i + 1 }))]],
        [/COUNT\(\*\) AS photo_count FROM stock_opname_item_photos/, [[{ photo_count: precount }]]],
        [/INSERT INTO stock_opname_item_photos/, insert || [{ affectedRows: 1, insertId: 77 }]],
        [/SELECT id, uploaded_at FROM stock_opname_item_photos WHERE id = \?/, [[{ id: 77, uploaded_at: '2026-12-17 09:30:00' }]]]
    ];
}

describe('addPhoto', () => {
    test('compresses, uploads before the transaction, then inserts under session -> item -> photo locks', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { calls, connection } = setup(addHandlers({ precount: 2 }));
        const order = [];
        storage.uploadBuffer.mockImplementation(async (key, buffer, type) => {
            order.push(connection.beginTransaction.mock.calls.length === 0 ? 'upload-before-tx' : 'upload-in-tx');
            storage.objects.set(key, { buffer, type });
        });

        const result = await Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: jpeg, actor: STAFF, doctor: false });
        expect(result).toEqual({ id: 77, uploaded_at: '2026-12-17 09:30:00' });
        expect(order).toEqual(['upload-before-tx']);

        const [key, stored, type] = storage.uploadBuffer.mock.calls[0];
        expect(key).toMatch(KEY_RE);
        expect(type).toBe('image/webp');
        expect(stored.subarray(0, 4).toString('latin1')).toBe('RIFF');
        expect(stored.subarray(8, 12).toString('latin1')).toBe('WEBP');
        expect(stored.equals(jpeg)).toBe(false);
        expect(storage.uploadBuffer).toHaveBeenCalledTimes(1);

        const lockSession = calls.findIndex((c) => /stock_opname_sessions WHERE id = \? FOR UPDATE/.test(c.sql));
        const lockItem = calls.findIndex((c) => /stock_opname_items WHERE id = \? AND session_id = \? FOR UPDATE/.test(c.sql));
        const lockPhotos = calls.findIndex((c) => /item_photos WHERE item_id = \? FOR UPDATE/.test(c.sql));
        const insert = calls.findIndex((c) => /INSERT INTO stock_opname_item_photos/.test(c.sql));
        expect(lockSession).toBeGreaterThan(-1);
        expect(lockItem).toBeGreaterThan(lockSession);
        expect(lockPhotos).toBeGreaterThan(lockItem);
        expect(insert).toBeGreaterThan(lockPhotos);
        // item, session, key, bytes, width, height, uploader
        expect(calls[insert].params).toEqual([100, 12, key, stored.length, 960, 1280, 'Staf Uji']);
        expect(connection.commit).toHaveBeenCalledTimes(1);

        // the original never reaches the database or a log line
        for (const call of calls) for (const p of call.params || []) expect(Buffer.isBuffer(p)).toBe(false);
        for (const fn of [logger.info, logger.warn, logger.error, logger.debug]) {
            for (const args of fn.mock.calls) expect(JSON.stringify(args)).not.toMatch(/"type":"Buffer"/);
        }
    });

    test('a fourth photo is refused before anything is uploaded', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { calls } = setup(addHandlers({ precount: 3 }));
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: jpeg, actor: STAFF }), 400, 'Maksimal 3 foto per obat.');
        expect(storage.uploadBuffer).not.toHaveBeenCalled();
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
    });

    test('a fourth photo that arrives in a race is refused under the lock and its upload is deleted', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { calls, connection } = setup(addHandlers({ precount: 2, lockedCount: 3 }));
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF }), 400, 'Maksimal 3 foto per obat.');
        const key = storage.uploadBuffer.mock.calls[0][0];
        expect(storage.deleteFile).toHaveBeenCalledWith(key);
        expect(storage.objects.size).toBe(0);
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('upload after the session was sent is refused, nothing uploaded', async () => {
        for (const status of ['submitted', 'closed', 'missed', 'cancelled']) {
            const storage = memoryStorage();
            Photos.setStorage(storage);
            setup(addHandlers({ session: { id: 12, status, doctor_only: 0 } }));
            await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF }), 409, 'Sesi sudah dikirim');
            expect(storage.uploadBuffer).not.toHaveBeenCalled();
        }
    });

    test('staff uploading to a doctor-only or scheduled session gets 404; the doctor may upload to doctor-only', async () => {
        for (const session of [{ id: 12, status: 'open', doctor_only: 1 }, { id: 12, status: 'scheduled', doctor_only: 0 }]) {
            const storage = memoryStorage();
            Photos.setStorage(storage);
            setup(addHandlers({ session }));
            await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF, doctor: false }), 404, 'Sesi tidak ditemukan');
            expect(storage.uploadBuffer).not.toHaveBeenCalled();
        }
        const storage = memoryStorage();
        Photos.setStorage(storage);
        setup(addHandlers({ session: { id: 12, status: 'open', doctor_only: 1 } }));
        const result = await Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: DOCTOR, doctor: true });
        expect(result.id).toBe(77);
    });

    test('an item of another session is 404, nothing uploaded', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        setup(addHandlers({ item: null }));
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 999, buffer: small, actor: STAFF }), 404, 'Item tidak ditemukan');
        expect(storage.uploadBuffer).not.toHaveBeenCalled();
    });

    test('an unreadable file is refused before upload', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        setup(addHandlers());
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: Buffer.from('teks'), actor: STAFF }), 400, UNREADABLE);
        expect(storage.uploadBuffer).not.toHaveBeenCalled();
    });

    test('the insert fails after the upload: the object is removed and the error is passed on', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { connection } = setup(addHandlers({ insert: () => { throw Object.assign(new Error('db down'), { code: 'ECONNRESET' }); } }));
        await expect(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF })).rejects.toThrow('db down');
        const key = storage.uploadBuffer.mock.calls[0][0];
        expect(key).toMatch(KEY_RE);
        expect(storage.deleteFile).toHaveBeenCalledWith(key);
        expect(storage.objects.size).toBe(0);
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('a failed R2 upload inserts nothing and answers 503', async () => {
        const storage = memoryStorage({ uploadBuffer: jest.fn(async () => { throw new Error('R2 timeout'); }) });
        Photos.setStorage(storage);
        const { calls, connection } = setup(addHandlers());
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF }), 503, STORAGE_DOWN);
        expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
        expect(connection.beginTransaction).not.toHaveBeenCalled();
    });

    test('R2 not configured answers 503 without uploading', async () => {
        const storage = memoryStorage({ isR2Configured: jest.fn(() => false) });
        Photos.setStorage(storage);
        setup(addHandlers());
        await expectError(Photos.addPhoto({ sessionId: 12, itemId: 100, buffer: small, actor: STAFF }), 503, STORAGE_DOWN);
        expect(storage.uploadBuffer).not.toHaveBeenCalled();
    });
});

function removeHandlers({ session = OPEN, item = { id: 100, counted_qty: null }, photos = [{ id: 5, r2_key: 'stock-opname-photos/12/100-aaaaaaaaaaaaaaaa.webp' }] } = {}) {
    return [
        [/FROM stock_opname_sessions WHERE id = \? FOR UPDATE/, [[session]]],
        [/FROM stock_opname_items WHERE id = \? AND session_id = \? FOR UPDATE/, [item ? [item] : []]],
        [/FROM stock_opname_item_photos WHERE item_id = \? ORDER BY id FOR UPDATE/, [photos]],
        [/DELETE FROM stock_opname_item_photos WHERE id = \?/, [{ affectedRows: 1 }]]
    ];
}
const TWO = [
    { id: 5, r2_key: 'stock-opname-photos/12/100-aaaaaaaaaaaaaaaa.webp' },
    { id: 6, r2_key: 'stock-opname-photos/12/100-bbbbbbbbbbbbbbbb.webp' }
];

describe('removePhoto', () => {
    test('deletes the file first, under the row locks, then the row; one audit line without key or stock', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { calls, connection } = setup(removeHandlers({ item: { id: 100, counted_qty: 4 }, photos: TWO }));
        storage.deleteFile.mockImplementation(async () => {
            expect(connection.commit).not.toHaveBeenCalled();
            expect(calls.some((c) => /DELETE FROM stock_opname_item_photos/.test(c.sql))).toBe(false);
            expect(calls.some((c) => /FROM stock_opname_item_photos WHERE item_id = \? ORDER BY id FOR UPDATE/.test(c.sql))).toBe(true);
            return { success: true };
        });
        logger.info.mockClear();
        expect(await Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 6, actor: STAFF })).toEqual({ success: true });
        const del = calls.find((c) => /DELETE FROM stock_opname_item_photos/.test(c.sql));
        expect(del.params).toEqual([6, 100]);
        expect(connection.commit).toHaveBeenCalledTimes(1);
        expect(storage.deleteFile).toHaveBeenCalledWith('stock-opname-photos/12/100-bbbbbbbbbbbbbbbb.webp');

        const audit = logger.info.mock.calls.filter((c) => /photo removed/i.test(c[0]));
        expect(audit).toHaveLength(1);
        expect(audit[0][1]).toEqual({ actor: 'Staf Uji', sessionId: 12, itemId: 100, photoId: 6 });
        const text = JSON.stringify(audit[0]);
        expect(text).not.toContain('stock-opname-photos');
        expect(Object.keys(audit[0][1]).join(' ')).not.toMatch(/counted|qty|stock|key/i);
    });

    test('a failing R2 delete keeps the row, rolls back and answers 503', async () => {
        const storage = memoryStorage({ deleteFile: jest.fn(async () => { throw new Error('R2 down'); }) });
        Photos.setStorage(storage);
        const { calls, connection } = setup(removeHandlers({ photos: TWO }));
        await expectError(Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF }), 503, STORAGE_DOWN);
        expect(calls.some((c) => /DELETE FROM stock_opname_item_photos/.test(c.sql))).toBe(false);
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.commit).not.toHaveBeenCalled();
    });

    test('an object that is already gone counts as deleted', async () => {
        const gone = Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
        const storage = memoryStorage({ deleteFile: jest.fn(async () => { throw gone; }) });
        Photos.setStorage(storage);
        const { calls } = setup(removeHandlers({ photos: TWO }));
        expect(await Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF })).toEqual({ success: true });
        expect(calls.some((c) => /DELETE FROM stock_opname_item_photos/.test(c.sql))).toBe(true);
    });

    test('the only photo of a counted item cannot be removed; of an uncounted item it can', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const counted = setup(removeHandlers({ item: { id: 100, counted_qty: 0 } }));
        await expectError(Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF }), 400, 'Minimal satu foto untuk hitungan ini.');
        expect(counted.calls.some((c) => /DELETE/.test(c.sql))).toBe(false);
        expect(storage.deleteFile).not.toHaveBeenCalled();

        setup(removeHandlers({ item: { id: 100, counted_qty: null } }));
        expect(await Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF })).toEqual({ success: true });
    });

    test('removing after the session was sent is refused', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        const { calls } = setup(removeHandlers({ session: { id: 12, status: 'submitted', doctor_only: 0 }, photos: TWO }));
        await expectError(Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF }), 409, 'Sesi sudah dikirim');
        expect(calls.some((c) => /DELETE/.test(c.sql))).toBe(false);
    });

    test('a photo of another item or a hidden session is 404', async () => {
        Photos.setStorage(memoryStorage());
        setup(removeHandlers({ photos: TWO }));
        await expectError(Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 99, actor: STAFF }), 404, 'Foto tidak ditemukan');
        setup(removeHandlers({ session: { id: 12, status: 'open', doctor_only: 1 }, photos: TWO }));
        await expectError(Photos.removePhoto({ sessionId: 12, itemId: 100, photoId: 5, actor: STAFF }), 404, 'Sesi tidak ditemukan');
    });

});

describe('getPhotoFile', () => {
    const KEY = 'stock-opname-photos/12/100-aaaaaaaaaaaaaaaa.webp';
    function fileHandlers(row) {
        return [[/FROM stock_opname_item_photos p\s+JOIN stock_opname_sessions s/, [row ? [row] : []]]];
    }

    test('staff get a photo of an open, visible session as image/webp', async () => {
        const storage = memoryStorage();
        storage.objects.set(KEY, { buffer: Buffer.from('webp-bytes') });
        Photos.setStorage(storage);
        setup(fileHandlers({ id: 5, r2_key: KEY, status: 'open', doctor_only: 0 }));
        const file = await Photos.getPhotoFile({ photoId: 5, doctor: false });
        expect(file).toEqual({ buffer: Buffer.from('webp-bytes'), contentType: 'image/webp' });
    });

    test('staff get 404 for a photo of a doctor-only, scheduled or already sent session; the doctor gets it', async () => {
        for (const session of [
            { status: 'open', doctor_only: 1 }, { status: 'scheduled', doctor_only: 0 },
            { status: 'submitted', doctor_only: 0 }, { status: 'closed', doctor_only: 0 }
        ]) {
            const storage = memoryStorage();
            storage.objects.set(KEY, { buffer: Buffer.from('x') });
            Photos.setStorage(storage);
            setup(fileHandlers({ id: 5, r2_key: KEY, ...session }));
            await expectError(Photos.getPhotoFile({ photoId: 5, doctor: false }), 404, 'Foto tidak ditemukan');
            expect(storage.getFileBuffer).not.toHaveBeenCalled();

            setup(fileHandlers({ id: 5, r2_key: KEY, ...session }));
            expect((await Photos.getPhotoFile({ photoId: 5, doctor: true })).contentType).toBe('image/webp');
        }
    });

    test('a missing photo or a key outside the photo folder is 404 without reading R2', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        setup(fileHandlers(null));
        await expectError(Photos.getPhotoFile({ photoId: 5, doctor: true }), 404, 'Foto tidak ditemukan');
        for (const key of ['invoices/01012026/DRD0001inv.pdf', 'stock-opname-photos/../invoices/a.pdf']) {
            setup(fileHandlers({ id: 5, r2_key: key, status: 'open', doctor_only: 0 }));
            await expectError(Photos.getPhotoFile({ photoId: 5, doctor: true }), 404, 'Foto tidak ditemukan');
        }
        expect(storage.getFileBuffer).not.toHaveBeenCalled();
    });

    test('an R2 read failure answers 503', async () => {
        Photos.setStorage(memoryStorage({ getFileBuffer: jest.fn(async () => { throw new Error('R2 down'); }) }));
        setup(fileHandlers({ id: 5, r2_key: KEY, status: 'open', doctor_only: 0 }));
        await expectError(Photos.getPhotoFile({ photoId: 5, doctor: false }), 503, STORAGE_DOWN);
    });

    test('an object missing in R2 answers 404, not 503', async () => {
        const gone = Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
        Photos.setStorage(memoryStorage({ getFileBuffer: jest.fn(async () => { throw gone; }) }));
        setup(fileHandlers({ id: 5, r2_key: KEY, status: 'open', doctor_only: 0 }));
        await expectError(Photos.getPhotoFile({ photoId: 5, doctor: false }), 404, 'Foto tidak ditemukan');
    });
});

describe('listPhotosByItems', () => {
    test('maps item id to id and upload time only, in upload order', async () => {
        const { calls } = setup([[/FROM stock_opname_item_photos/, [[
            { id: 5, item_id: 100, uploaded_at: 't1', r2_key: 'secret', bytes: 9, uploaded_by: 'x' },
            { id: 6, item_id: 100, uploaded_at: 't2', r2_key: 'secret', bytes: 9, uploaded_by: 'x' },
            { id: 7, item_id: 101, uploaded_at: 't3', r2_key: 'secret', bytes: 9, uploaded_by: 'x' }
        ]]]]);
        const map = await Photos.listPhotosByItems([100, 101, 102], mockConnection);
        expect(map.get(100)).toEqual([{ id: 5, uploaded_at: 't1' }, { id: 6, uploaded_at: 't2' }]);
        expect(map.get(101)).toEqual([{ id: 7, uploaded_at: 't3' }]);
        expect(map.get(102)).toBeUndefined();
        expect(calls[0].sql).toMatch(/ORDER BY item_id, id/);
        expect(calls[0].params).toEqual([[100, 101, 102]]);
    });

    test('no items, no query', async () => {
        const { calls } = setup([]);
        expect((await Photos.listPhotosByItems([], mockConnection)).size).toBe(0);
        expect(calls).toHaveLength(0);
    });

    test('withPhotoUrls adds the doctor file address to each photo', () => {
        const map = new Map([[100, [{ id: 5, uploaded_at: 't1' }]]]);
        const rows = Photos.withPhotoUrls([{ id: 100, x: 1 }, { id: 101 }], (row) => row.id, map, (id) => `/f/${id}`);
        expect(rows).toEqual([
            { id: 100, x: 1, photos: [{ id: 5, uploaded_at: 't1', url: '/f/5' }] },
            { id: 101, photos: [] }
        ]);
    });
});

describe('purgeExpiredPhotos', () => {
    test('deletes file then row for photos older than 6 months; a failed file delete keeps its row and the rest go on', async () => {
        const rows = [
            { id: 1, r2_key: 'stock-opname-photos/1/1-aaaaaaaaaaaaaaaa.webp' },
            { id: 2, r2_key: 'stock-opname-photos/1/2-bbbbbbbbbbbbbbbb.webp' },
            { id: 3, r2_key: 'stock-opname-photos/1/3-cccccccccccccccc.webp' }
        ];
        const storage = memoryStorage({
            deleteFile: jest.fn(async (key) => { if (key.includes('/2-')) throw new Error('R2 down'); return { success: true }; })
        });
        Photos.setStorage(storage);
        const { calls } = setup([
            [/SELECT id, r2_key FROM stock_opname_item_photos[\s\S]*uploaded_at < \?/, (params) => [rows.filter((r) => r.id > params[1])]],
            [/DELETE FROM stock_opname_item_photos WHERE id = \?/, [{ affectedRows: 1 }]]
        ]);
        const now = new Date(2026, 11, 17, 3, 15, 0);
        expect(await Photos.purgeExpiredPhotos(now)).toEqual({ deleted: 2, failed: 1 });

        const select = calls.find((c) => /SELECT id, r2_key/.test(c.sql));
        expect(select.params[0]).toEqual(new Date(2026, 5, 17, 3, 15, 0));
        const deletes = calls.filter((c) => /DELETE FROM stock_opname_item_photos/.test(c.sql)).map((c) => c.params[0]);
        expect(deletes).toEqual([1, 3]);
        expect(storage.deleteFile.mock.calls.map((c) => c[0])).toEqual(rows.map((r) => r.r2_key));
    });

    test('the cutoff day is clamped to the last day of the target month', async () => {
        for (const [now, expected] of [
            [new Date(2026, 7, 31, 3, 15, 0), new Date(2026, 1, 28, 3, 15, 0)],
            [new Date(2028, 7, 31, 3, 15, 0), new Date(2028, 1, 29, 3, 15, 0)],
            [new Date(2026, 11, 31, 1, 0, 0), new Date(2026, 5, 30, 1, 0, 0)],
            [new Date(2027, 2, 31, 2, 0, 0), new Date(2026, 8, 30, 2, 0, 0)]
        ]) {
            Photos.setStorage(memoryStorage());
            const { calls } = setup([[/SELECT id, r2_key FROM stock_opname_item_photos/, [[]]]]);
            await Photos.purgeExpiredPhotos(now);
            expect(calls[0].params[0]).toEqual(expected);
        }
    });

    test('a key outside the photo folder is never deleted from R2 and counts as failed', async () => {
        const storage = memoryStorage();
        Photos.setStorage(storage);
        setup([
            [/SELECT id, r2_key FROM stock_opname_item_photos/, (params) => [params[1] === 0 ? [{ id: 4, r2_key: 'invoices/a.pdf' }] : []]],
            [/DELETE FROM stock_opname_item_photos/, [{ affectedRows: 1 }]]
        ]);
        expect(await Photos.purgeExpiredPhotos(new Date(2026, 11, 17))).toEqual({ deleted: 0, failed: 1 });
        expect(storage.deleteFile).not.toHaveBeenCalled();
    });
});
