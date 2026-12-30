// The block of the retired patient app (server.js) and the Inbox Pasien app on old Android browsers.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const request = require('supertest');

const source = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8').replace(/\r\n/g, '\n');
const block = source.slice(source.indexOf('function isLegacyPatientNativeAppRequest(req) {'), source.indexOf('// Smart rate limiting'));
const app = express();
vm.runInNewContext(block, { app, logger: { warn() {} }, requestAuditUrl: () => '', LEGACY_PATIENT_NATIVE_APP_MESSAGE: 'Retired' });
app.use((req, res) => res.json({ reached: true }));

// The built-in browser of several Android phones.
const VERSION_N = 'Mozilla/5.0 (Linux; U; Android 13; id-id) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/112.0.0.0 Mobile Safari/537.36';
const get = (headers = {}, address = '/api/community-chat/inbox') => request(app).get(address).set('User-Agent', VERSION_N).set(headers);

test('the inbox app passes', async () => {
    expect((await get({ 'X-Staff-Inbox': '1' })).status).toBe(200);
});

test.each([[{}], [{ 'X-Staff-Inbox': '0' }], [{ 'X-Staff-Inbox': '' }]])('with %j the old app stays blocked', async headers => {
    const response = await get(headers);
    expect(response.status).toBe(410);
    expect(response.body.code).toBe('LEGACY_PATIENT_APP_DISABLED');
    expect((await get({ ...headers, Origin: 'capacitor://localhost' }, '/api/patients')).status).toBe(410);
});
