'use strict';

// sendViaMetaCloud logs only the last 4 digits of the number (success, Meta error, exception).
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const logger = require('../../utils/logger');
const whatsappService = require('../../services/whatsappService');

const PHONE = '081234567890';
const savedFetch = global.fetch;
const savedMeta = whatsappService.meta;

beforeEach(() => {
    jest.clearAllMocks();
    whatsappService.meta = { enabled: true, accessToken: 'tok', phoneNumberId: '1', apiVersion: 'v21.0' };
});
afterAll(() => {
    global.fetch = savedFetch;
    whatsappService.meta = savedMeta;
});

function allLogs() {
    return JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]);
}

test('success log masks the phone', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) }));
    const res = await whatsappService.sendViaMetaCloud(PHONE, null, { templateName: 't' });
    expect(res.success).toBe(true);
    expect(logger.info).toHaveBeenCalled();
    expect(allLogs()).toContain('7890');
    expect(allLogs()).not.toMatch(/62812345|0812345|123456/);
});

test('Meta error log masks the phone', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 131026, message: 'x' } }) }));
    await whatsappService.sendViaMetaCloud(PHONE, null, { templateName: 't' });
    expect(logger.warn).toHaveBeenCalled();
    expect(allLogs()).not.toMatch(/62812345|0812345|123456/);
});

test('exception log masks the phone', async () => {
    global.fetch = jest.fn(async () => { throw new Error('network down'); });
    const res = await whatsappService.sendViaMetaCloud(PHONE, null, { templateName: 't' });
    expect(res).toMatchObject({ success: false, httpStatus: null });
    expect(logger.error).toHaveBeenCalled();
    expect(allLogs()).toContain('7890');
    expect(allLogs()).not.toMatch(/62812345|0812345|123456/);
});
