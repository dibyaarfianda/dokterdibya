'use strict';

const { parseEnvFile, assertSandboxTarget, parseArgs } = require('../../scripts/duitku-sandbox-signature-probe');

const SANDBOX_URL = 'https://sandbox.duitku.com/webapi/api/merchant/v2/inquiry';

describe('duitku-sandbox-signature-probe guards', () => {
    test('only sandbox merchants on sandbox.duitku.com are allowed', () => {
        expect(() => assertSandboxTarget('DS12345', SANDBOX_URL)).not.toThrow();
    });

    test.each([
        ['a production merchant code', 'D12345', SANDBOX_URL],
        ['an empty merchant code', '', SANDBOX_URL],
        ['the production host', 'DS12345', 'https://passport.duitku.com/webapi/api/merchant/v2/inquiry'],
        ['a look-alike host', 'DS12345', 'https://sandbox.duitku.com.example.test/webapi'],
        ['plain http', 'DS12345', 'http://sandbox.duitku.com/webapi'],
        ['an invalid URL', 'DS12345', 'not a url']
    ])('refuses %s', (_name, merchantCode, url) => {
        expect(() => assertSandboxTarget(merchantCode, url)).toThrow(/Refused/);
    });

    test('the env file parser keeps only the three known keys', () => {
        const values = parseEnvFile('# comment\nDUITKU_MERCHANT_CODE=DS1\r\nDUITKU_API_KEY = "abc=def"\nDUITKU_CALLBACK_URL=https://example.test/cb\nDUITKU_PRODUCTION=true\nJWT_SECRET=x\n');
        expect(values).toEqual({ DUITKU_MERCHANT_CODE: 'DS1', DUITKU_API_KEY: 'abc=def', DUITKU_CALLBACK_URL: 'https://example.test/cb' });
    });

    test('parses options and flags', () => {
        expect(parseArgs(['--version', '2num', '--amount', '10000', '--wrong-sig'])).toEqual({ version: '2num', amount: '10000', 'wrong-sig': true });
    });
});
