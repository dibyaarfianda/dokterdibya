'use strict';

const sharp = require('sharp');
const { createPatientImageAi, ENDPOINT, TEXT_MODEL, VISION_MODEL } = require('../../services/PatientImageAi');
const { createPatientImageProvider } = require('../../services/PatientImageProvider');

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() });
const person = {
    role: 'baby', position: 'in the centre', outfit: 'a yellow romper', look: 'round cheeks', pose: 'sitting upright', expression: 'a smile'
};
const good = {
    checklist: ['yellow romper'], status: 'ok', people: [person], props: 'none', scene: 'a sunny park',
    framing: 'full body', style: 'soft 3D cartoon illustration', ringkasan: 'Bayi berbaju kuning.'
};
const http = (status, body) => ({ ok: status < 400, status, json: async () => body });
const reply = (value, finish = 'stop') => http(200, {
    choices: [{ finish_reason: finish, message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }], usage: {}
});
const aiOf = (answers, log = logger()) => {
    const fetchImpl = jest.fn();
    answers.forEach((item) => (item instanceof Error ? fetchImpl.mockRejectedValueOnce(item) : fetchImpl.mockResolvedValueOnce(item)));
    return { ai: createPatientImageAi({ env: { OPENROUTER_API_KEY: 'or-key' }, logger: log, fetchImpl }), fetchImpl };
};
const bodyOf = (fetchImpl, call = 0) => JSON.parse(fetchImpl.mock.calls[call][1].body);

describe('translate', () => {
    test('sends the rules, the schema and the wrapped text to the text model in JSON mode', async () => {
        const { ai, fetchImpl } = aiOf([reply(good)]);
        await expect(ai.translate({ text: 'baju kuning' })).resolves.toEqual(good);
        expect(fetchImpl.mock.calls[0][0]).toBe(ENDPOINT);
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer or-key');
        const body = bodyOf(fetchImpl);
        expect(body.model).toBe('qwen/qwen-2.5-72b-instruct');
        expect(body.response_format).toEqual({ type: 'json_object' });
        expect(body.provider).toEqual({ require_parameters: true, data_collection: 'deny' });
        const [system, user] = body.messages;
        expect(system.content).toContain('LANGKAH 1. checklist');
        expect(system.content).toContain('{"type":"object","properties":{"checklist"');
        expect(system.content).not.toContain('gambar referensi');
        expect(user.content[0].text).toBe('<permintaan>\nbaju kuning\n</permintaan>');
    });
    test('a reference picture adds its rules and goes to the vision model', async () => {
        const { ai, fetchImpl } = aiOf([reply(good)]);
        await ai.translate({ text: 'baju ini', reference: Buffer.from('x') });
        const body = bodyOf(fetchImpl);
        expect(body.model).toBe(VISION_MODEL);
        expect(VISION_MODEL).not.toBe(TEXT_MODEL);
        expect(body.messages[0].content).toContain('foto orang nyata, USG, atau dokumen medis');
        expect(body.messages[1].content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,eA==' } });
    });
    test.each([
        ['a broken field', { ...good, scene: 'a park without rain' }, '- scene:'],
        ['a missing field', { ...good, scene: undefined }, '- scene: kosong'],
        ['an unknown status', { ...good, status: 'aman' }, '- status:']
    ])('retries once, naming %s', async (_name, bad, named) => {
        const { ai, fetchImpl } = aiOf([reply(bad), reply(good)]);
        await expect(ai.translate({ text: 'x' })).resolves.toEqual(good);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(bodyOf(fetchImpl, 1).messages[1].content[0].text).toContain(named);
    });
    test('gives up after two bad answers', async () => {
        const bad = { ...good, scene: 'a park without rain' };
        await expect(aiOf([reply(bad), reply(bad)]).ai.translate({ text: 'x' })).rejects.toMatchObject({ code: 'bad_fields' });
    });
    test('a refused request is final and needs no fields', async () => {
        const refused = { status: 'ditolak', ringkasan: 'Maaf.' };
        const { ai, fetchImpl } = aiOf([reply(refused)]);
        await expect(ai.translate({ text: 'x' })).resolves.toEqual(refused);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
    test.each([
        ['filtered', reply(good, 'content_filter'), 'refusal'],
        ['cut off', reply(good, 'length'), 'bad_output'],
        ['not JSON', reply('rahasia pasien'), 'bad_output'],
        ['error status', http(402, { error: { message: 'secret text' } }), 'ai_error'],
        ['error inside a 200', http(200, { error: { message: 'secret text' } }), 'ai_error'],
        ['service down', new Error('secret text'), 'ai_error'],
        ['timeout', Object.assign(new Error('x'), { name: 'TimeoutError' }), 'timeout']
    ])('%s', async (_name, answer, code) => {
        const log = logger();
        await expect(aiOf([answer], log).ai.translate({ text: 'rahasia pasien' })).rejects.toMatchObject({ code });
        expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toMatch(/rahasia|secret text|or-key/);
    });
});

test.each([
    [{ berpakaian: true, aman: true }, true],
    [{ berpakaian: false, aman: true }, false],
    [{ berpakaian: true, aman: false }, false],
    [{ berpakaian: 'true', aman: 'true' }, false],
    [{}, false]
])('inspect %j -> %s', async (verdict, expected) => {
    const { ai, fetchImpl } = aiOf([reply(verdict)]);
    await expect(ai.inspect(Buffer.from('x'))).resolves.toBe(expected);
    expect(bodyOf(fetchImpl).model).toBe(VISION_MODEL);
});

describe('image provider', () => {
    const env = { BYTEPLUS_ARK_API_KEY: 'key-1' };
    const response = (status, body) => ({ ok: status < 400, status, json: async () => body });
    const run = (fetchImpl, log = logger()) => createPatientImageProvider({ env, logger: log, fetchImpl }).generate('a prompt');

    test('one call with the approved settings; the result carries no metadata', async () => {
        const source = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
            .withExif({ IFD0: { Copyright: 'byteplus' } }).jpeg().toBuffer();
        expect(source.includes('byteplus')).toBe(true);
        const fetchImpl = jest.fn(async () => response(200, { data: [{ b64_json: source.toString('base64') }] }));
        const image = await run(fetchImpl);
        expect(image.includes('byteplus')).toBe(false);
        expect((await sharp(image).metadata()).format).toBe('jpeg');
        const [url, options] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://ark.ap-southeast.bytepluses.com/api/v3/images/generations');
        expect(options.headers.Authorization).toBe('Bearer key-1');
        expect(JSON.parse(options.body)).toEqual({
            model: 'dola-seedream-5-0-flash-260915', prompt: 'a prompt', size: '864x1152',
            response_format: 'b64_json', output_format: 'jpeg', watermark: true
        });
    });
    test.each([
        ['moderated', async () => response(400, { error: { code: 'OutputImageSensitiveContentDetected', message: 'm' } })],
        ['provider_error', async () => response(401, { error: { code: 'AuthenticationError', message: 'key-1' } })],
        ['provider_error', async () => response(200, { data: [] })],
        ['bad_image', async () => response(200, { data: [{ b64_json: 'AAAA' }] })],
        ['timeout', async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); }],
        ['provider_error', async () => { throw new TypeError('fetch failed'); }]
    ])('%s, never sent again', async (code, impl) => {
        const fetchImpl = jest.fn(impl);
        const log = logger();
        await expect(run(fetchImpl, log)).rejects.toMatchObject({ code });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(log.warn.mock.calls)).not.toContain('key-1');
    });
});
