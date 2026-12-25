'use strict';

const sharp = require('sharp');
const { createPatientImageAi } = require('../../services/PatientImageAi');
const { createPatientImageProvider } = require('../../services/PatientImageProvider');

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() });
const person = {
    role: 'baby', position: 'in the centre', outfit: 'a yellow romper', look: 'round cheeks', pose: 'sitting upright', expression: 'a smile'
};
const good = {
    checklist: ['yellow romper'], status: 'ok', people: [person], props: 'none', scene: 'a sunny park',
    framing: 'full body', style: 'soft 3D cartoon illustration', ringkasan: 'Bayi berbaju kuning.'
};
const reply = (value, stop = 'end_turn') => ({ stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(value) }], usage: {} });
const clientOf = (...answers) => {
    const create = jest.fn();
    answers.forEach((item) => (item instanceof Error ? create.mockRejectedValueOnce(item) : create.mockResolvedValueOnce(item)));
    return { messages: { create } };
};

describe('translate', () => {
    test('sends the rules, the wrapped text and the schema', async () => {
        const client = clientOf(reply(good));
        await expect(createPatientImageAi({ client, env: {}, logger: logger() }).translate({ text: 'baju kuning' })).resolves.toEqual(good);
        const [body, options] = client.messages.create.mock.calls[0];
        expect(body.model).toBe('claude-haiku-5-5');
        expect(body.output_config.effort).toBe('low');
        expect(Object.keys(body.output_config.format.schema.properties)[0]).toBe('checklist');
        expect(body.system).toContain('LANGKAH 1. checklist');
        expect(body.system).not.toContain('gambar referensi');
        expect(body.messages[0].content[0].text).toBe('<permintaan>\nbaju kuning\n</permintaan>');
        expect(options).toMatchObject({ timeout: 15000, maxRetries: 0 });
    });
    test('a reference picture adds its rules', async () => {
        const client = clientOf(reply(good));
        await createPatientImageAi({ client, env: {}, logger: logger() }).translate({ text: 'baju ini', reference: Buffer.from('x') });
        const body = client.messages.create.mock.calls[0][0];
        expect(body.system).toContain('foto orang nyata, USG, atau dokumen medis');
        expect(body.messages[0].content[0].type).toBe('image');
    });
    test('retries once, naming the broken field', async () => {
        const client = clientOf(reply({ ...good, scene: 'a park without rain' }), reply(good));
        await createPatientImageAi({ client, env: {}, logger: logger() }).translate({ text: 'x' });
        expect(client.messages.create).toHaveBeenCalledTimes(2);
        expect(client.messages.create.mock.calls[1][0].messages[0].content[0].text).toContain('- scene:');
    });
    test('gives up after two bad answers', async () => {
        const bad = reply({ ...good, scene: 'a park without rain' });
        await expect(createPatientImageAi({ client: clientOf(bad, bad), env: {}, logger: logger() }).translate({ text: 'x' }))
            .rejects.toMatchObject({ code: 'bad_fields' });
    });
    test('a refused request is final and needs no fields', async () => {
        const refused = { ...good, status: 'ditolak', people: [], scene: '' };
        const client = clientOf(reply(refused));
        await expect(createPatientImageAi({ client, env: {}, logger: logger() }).translate({ text: 'x' })).resolves.toEqual(refused);
        expect(client.messages.create).toHaveBeenCalledTimes(1);
    });
    test.each([
        ['refusal', reply(good, 'refusal'), 'refusal'],
        ['cut off', reply(good, 'max_tokens'), 'bad_output'],
        ['service down', new Error('secret text'), 'ai_error']
    ])('%s', async (_name, answer, code) => {
        const log = logger();
        await expect(createPatientImageAi({ client: clientOf(answer), env: {}, logger: log }).translate({ text: 'rahasia pasien' }))
            .rejects.toMatchObject({ code });
        expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toMatch(/rahasia|secret text/);
    });
    test('times out', async () => {
        const client = { messages: { create: () => new Promise(() => {}) } };
        await expect(createPatientImageAi({ client, env: { PATIENT_IMAGE_AI_TIMEOUT_MS: '1000' }, logger: logger() }).translate({ text: 'x' }))
            .rejects.toMatchObject({ code: 'timeout' });
    });
});

test.each([
    [{ berpakaian: true, aman: true }, true],
    [{ berpakaian: false, aman: true }, false],
    [{ berpakaian: true, aman: false }, false],
    [{}, false]
])('inspect %j -> %s', async (verdict, expected) => {
    await expect(createPatientImageAi({ client: clientOf(reply(verdict)), env: {}, logger: logger() }).inspect(Buffer.from('x')))
        .resolves.toBe(expected);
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
