#!/usr/bin/env node
'use strict';

/**
 * Probe how the Duitku SANDBOX handles signature V1 and V2. No database, no app .env.
 *
 * Credentials come from a file given as the first argument (KEY=VALUE lines, keep it chmod 600):
 *   DUITKU_MERCHANT_CODE=DS.....
 *   DUITKU_API_KEY=...
 *   DUITKU_CALLBACK_URL=https://<public host>/<path that reaches "listen">
 * The script refuses to run unless the merchant code starts with "DS" and every request goes to
 * sandbox.duitku.com. It never pays an order: pay in the sandbox simulator yourself.
 *
 * Usage (from staff/backend):
 *   node scripts/duitku-sandbox-signature-probe.js <env-file> listen --port 4599
 *   node scripts/duitku-sandbox-signature-probe.js <env-file> inquiry --version 1|2|2num --method I1 --amount 10000 [--email x] [--wrong-sig]
 *
 * inquiry --version:
 *   1     signature V1, no signatureVersion field (real createTransaction)
 *   2     signature V2, signatureVersion "2" as a string (real createTransaction)
 *   2num  signature V2, signatureVersion 2 as a number (posted directly)
 * --wrong-sig: signatureVersion "2" with a V1 signature (posted directly); Duitku should refuse it.
 */

const fs = require('fs');

const SANDBOX_HOST = 'sandbox.duitku.com';
const SANDBOX_INQUIRY_URL = `https://${SANDBOX_HOST}/webapi/api/merchant/v2/inquiry`;
const ENV_KEYS = ['DUITKU_MERCHANT_CODE', 'DUITKU_API_KEY', 'DUITKU_CALLBACK_URL'];
const V2_CALLBACK_FIELDS = ['reference', 'paymentCode', 'resultCode', 'publisherOrderId'];

/** Parse KEY=VALUE lines; only the three known keys are kept. */
function parseEnvFile(text) {
    const values = {};
    for (const line of String(text).split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
        if (!match || !ENV_KEYS.includes(match[1])) continue;
        values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    return values;
}

/** Throw unless the merchant is a sandbox merchant and the URL points at the sandbox over HTTPS. */
function assertSandboxTarget(merchantCode, url) {
    if (!/^DS/.test(String(merchantCode || ''))) {
        throw new Error('Refused: the merchant code does not start with "DS" (not a sandbox merchant)');
    }
    let parsed;
    try {
        parsed = new URL(String(url));
    } catch (_error) {
        throw new Error('Refused: invalid Duitku URL');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== SANDBOX_HOST) {
        throw new Error(`Refused: ${parsed.hostname} is not ${SANDBOX_HOST}`);
    }
}

function parseArgs(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (!arg.startsWith('--')) continue;
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) options[arg.slice(2)] = true;
        else { options[arg.slice(2)] = next; i += 1; }
    }
    return options;
}

/** Load the credentials into process.env and return the real client, locked to the sandbox. */
function loadSandboxClient(envFile) {
    const values = parseEnvFile(fs.readFileSync(envFile, 'utf8'));
    if (!values.DUITKU_MERCHANT_CODE || !values.DUITKU_API_KEY) {
        throw new Error('The env file must set DUITKU_MERCHANT_CODE and DUITKU_API_KEY');
    }
    assertSandboxTarget(values.DUITKU_MERCHANT_CODE, SANDBOX_INQUIRY_URL);

    for (const key of Object.keys(process.env)) {
        if (key.startsWith('DUITKU_')) delete process.env[key];
    }
    Object.assign(process.env, values, { DUITKU_PRODUCTION: 'false' });

    // Every outgoing request is checked again, whatever host the client resolved.
    const axios = require('axios');
    axios.interceptors.request.use(config => {
        assertSandboxTarget(process.env.DUITKU_MERCHANT_CODE, config.url);
        return config;
    });

    const client = require('../utils/duitku-payment');
    if (client.isProduction()) throw new Error('Refused: the Duitku client resolved the production host');
    return { client, axios, values };
}

function listen(client, values, options) {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('listen needs --port <1024-65535>');
    const express = require('express');
    const app = express();

    app.post('/callback', express.urlencoded({ extended: false, limit: '100kb' }), (req, res) => {
        const body = req.body || {};
        console.log(`\n=== callback ${new Date().toISOString()} (${req.headers['content-type'] || 'no content-type'}) ===`);
        for (const [name, value] of Object.entries(body)) {
            const text = JSON.stringify(value);
            console.log(`  ${name} = ${text.includes(values.DUITKU_API_KEY) ? '[hidden]' : text}`);
        }
        const emptyFields = V2_CALLBACK_FIELDS.filter(name => name in body && body[name] === '');
        const missingFields = V2_CALLBACK_FIELDS.filter(name => !(name in body));
        console.log(`  -> matched signature version (V1 accepted): ${client.callbackSignatureVersion(body)}`);
        console.log(`  -> V2 fields present but empty: ${emptyFields.join(', ') || '-'}; absent: ${missingFields.join(', ') || '-'}`);
        res.status(200).json({ success: true });
    });
    app.use((req, res) => {
        console.log(`\n(ignored ${req.method} ${req.path})`);
        res.status(404).end();
    });

    app.listen(port, '127.0.0.1', () => console.log(`Listening on http://127.0.0.1:${port}/callback (Ctrl+C to stop)`));
}

async function inquiry(client, axios, values, options) {
    const version = String(options.version || '');
    const amount = Number(options.amount);
    const methodCode = typeof options.method === 'string' ? options.method : '';
    const email = typeof options.email === 'string' ? options.email : 'probe@example.com';
    const wrongSig = options['wrong-sig'] === true;
    if (!['1', '2', '2num'].includes(version) && !wrongSig) throw new Error('inquiry needs --version 1|2|2num (or --wrong-sig)');
    if (!methodCode) throw new Error('inquiry needs --method <Duitku payment code>');
    if (!Number.isInteger(amount) || amount < client.MIN_AMOUNT_IDR) throw new Error(`inquiry needs --amount <integer, at least ${client.MIN_AMOUNT_IDR}>`);
    if (!values.DUITKU_CALLBACK_URL) throw new Error('The env file must set DUITKU_CALLBACK_URL for inquiry');

    const label = wrongSig ? 'WRONGSIG' : `V${version.toUpperCase()}`;
    const orderRef = `PROBE-${label}-${Date.now()}`;
    const base = { orderRef, amount, methodCode, email, productDetails: `Signature probe ${label}`, customerName: 'Probe', expiryMinutes: 60 };
    console.log(`order ref: ${orderRef} (${label}, method ${methodCode}, amount ${amount})`);

    if (!wrongSig && version !== '2num') {
        if (version === '2') process.env.DUITKU_SIGNATURE_VERSION = '2';
        try {
            const result = await client.createTransaction(base);
            printResult({ statusCode: result.raw.statusCode, statusMessage: result.raw.statusMessage, ...result });
        } catch (error) {
            console.log(`REFUSED: ${error.message}`);
        }
        return;
    }

    // Same body as createTransaction, with the one deviation under test.
    const payload = {
        merchantCode: values.DUITKU_MERCHANT_CODE,
        paymentAmount: amount,
        paymentMethod: methodCode,
        merchantOrderId: orderRef,
        productDetails: base.productDetails,
        email,
        customerVaName: base.customerName,
        callbackUrl: values.DUITKU_CALLBACK_URL,
        returnUrl: 'https://sisiwanita.id/patient-menu.html',
        signature: wrongSig ? client.signInquiry(orderRef, amount) : client.signInquiryV2(orderRef, amount, email, methodCode),
        signatureVersion: wrongSig ? '2' : 2,
        expiryPeriod: base.expiryMinutes
    };
    const response = await axios.post(SANDBOX_INQUIRY_URL, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 30000,
        validateStatus: () => true
    });
    const data = response.data && typeof response.data === 'object' ? response.data : { statusMessage: String(response.data) };
    console.log(`HTTP ${response.status}`);
    printResult({ ...data, statusMessage: data.statusMessage || data.Message });
}

function printResult(result) {
    for (const name of ['statusCode', 'statusMessage', 'reference', 'vaNumber', 'paymentUrl']) {
        console.log(`  ${name}: ${result[name] === undefined || result[name] === null ? '-' : result[name]}`);
    }
}

async function main(argv) {
    const [envFile, command, ...rest] = argv;
    if (!envFile || !['listen', 'inquiry'].includes(command)) {
        console.log('Usage: node scripts/duitku-sandbox-signature-probe.js <env-file> listen --port N');
        console.log('       node scripts/duitku-sandbox-signature-probe.js <env-file> inquiry --version 1|2|2num --method <code> --amount <int> [--email x] [--wrong-sig]');
        process.exitCode = 1;
        return;
    }
    const { client, axios, values } = loadSandboxClient(envFile);
    const options = parseArgs(rest);
    if (command === 'listen') listen(client, values, options);
    else await inquiry(client, axios, values, options);
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { parseEnvFile, assertSandboxTarget, parseArgs };
