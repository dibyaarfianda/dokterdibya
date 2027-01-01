// Patient photos for the Inbox Pasien app.
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const sharp = require('sharp');
const logger = require('../../utils/logger');
const { createPatientPhoto } = require('../../services/PatientPhoto');

let picture;
beforeAll(async () => { picture = await sharp({ create: { width: 400, height: 300, channels: 3, background: 'red' } }).jpeg().toBuffer(); });
beforeEach(() => jest.clearAllMocks());

function load(photo_url, { size, response = { ok: true, arrayBuffer: async () => picture } } = {}) {
    const fetch = jest.fn(async () => { if (response instanceof Error) throw response; return response; });
    const getFileBuffer = jest.fn(async () => picture);
    const db = { query: jest.fn(async () => [photo_url === undefined ? [] : [{ photo_url }]]) };
    return createPatientPhoto({ db, fetch, storage: () => ({ getFileBuffer }) }).load('P1', size).then(photo => ({ photo, fetch, getFileBuffer }));
}

test('the Google picture, small', async () => {
    const { photo, fetch } = await load('https://lh3.googleusercontent.com/a/abc=s96-c');
    expect(fetch).toHaveBeenCalledWith('https://lh3.googleusercontent.com/a/abc=s108-c', expect.objectContaining({ redirect: 'error' }));
    expect(await sharp(photo).metadata()).toMatchObject({ format: 'webp', width: 108, height: 108 });
});

test('the large one asks Google for a large one', async () => {
    const { photo, fetch } = await load('https://lh3.googleusercontent.com/a/abc=s96-c', { size: 'large' });
    expect(fetch.mock.calls[0][0]).toBe('https://lh3.googleusercontent.com/a/abc=s720-c');
    expect(await sharp(photo).metadata()).toMatchObject({ width: 720, height: 720 });
});

test('an uploaded photo comes from our own storage', async () => {
    const { photo, fetch, getFileBuffer } = await load('/api/r2/profile-photos/x.png');
    expect(getFileBuffer).toHaveBeenCalledWith('profile-photos/x.png');
    expect(photo.length).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([
    undefined, null, '', 'x', 'http://lh3.googleusercontent.com/a', 'https://lh3.googleusercontent.com.evil.test/a', 'https://127.0.0.1/a',
    'https://lh3.googleusercontent.com:8443/a', '/api/r2/lab-results/x.png', '/api/r2/profile-photos/../invoices/x.png', 'file:///etc/passwd'
])('%s: nothing is fetched', async photo_url => {
    const { photo, fetch, getFileBuffer } = await load(photo_url);
    expect(photo).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(getFileBuffer).not.toHaveBeenCalled();
});

test('gone, unreachable or no picture: null, and the log does not hold the address', async () => {
    const address = 'https://lh3.googleusercontent.com/a/abc';
    for (const response of [{ ok: false }, new TypeError('fetch failed'), { ok: true, arrayBuffer: async () => Buffer.from('<html>') }]) {
        expect((await load(address, { response })).photo).toBeNull();
    }
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('googleusercontent');
});
