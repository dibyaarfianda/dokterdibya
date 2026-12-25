'use strict';

/**
 * One call to the image provider (BytePlus ModelArk, Seedream 5.0 Flash).
 * https://docs.byteplus.com/docs/en/modelark/image-generation-api.md (read 25 December 2026)
 *
 * Never resends: no idempotency key was found in the docs, so a second call could be billed twice.
 * Provider messages stay here; callers only see the codes below.
 */

const sharp = require('sharp');
const defaultLogger = require('../utils/logger');

const ENDPOINT = 'https://ark.ap-southeast.bytepluses.com/api/v3/images/generations';
const MODEL = 'dola-seedream-5-0-flash-260915';
const SIZE = '864x1152';
const TIMEOUT_MS = 90000;

class PatientImageProviderError extends Error {
    constructor(code) {
        super(code);
        this.name = 'PatientImageProviderError';
        this.code = code; // moderated | timeout | provider_error | bad_image
    }
}

function createPatientImageProvider({ env = process.env, logger = defaultLogger, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    function failure(status, providerCode, code) {
        logger.warn('[PatientImage] provider failed', { status, providerCode: String(providerCode || '').slice(0, 80), code });
        return new PatientImageProviderError(code);
    }

    /** @returns {Promise<Buffer>} JPEG, re-encoded so no provider metadata travels with it. */
    async function generate(prompt) {
        const started = Date.now();
        let response;
        let body;
        try {
            response = await fetchImpl(ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.BYTEPLUS_ARK_API_KEY}` },
                body: JSON.stringify({
                    model: MODEL,
                    prompt,
                    size: SIZE,
                    response_format: 'b64_json',
                    output_format: 'jpeg',
                    watermark: true
                }),
                signal: AbortSignal.timeout(timeoutMs)
            });
            body = await response.json();
        } catch (error) {
            const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
            throw failure(response ? response.status : null, error && error.name, timedOut ? 'timeout' : 'provider_error');
        }
        const item = body && Array.isArray(body.data) ? body.data[0] : null;
        const problem = (body && body.error) || (item && item.error);
        if (!response.ok || problem || !item || !item.b64_json) {
            const providerCode = problem && problem.code;
            throw failure(response.status, providerCode, /sensitive|moderation|risk|policy/i.test(String(providerCode)) ? 'moderated' : 'provider_error');
        }
        try {
            const image = await sharp(Buffer.from(item.b64_json, 'base64')).jpeg({ quality: 90 }).toBuffer();
            logger.info('[PatientImage] picture made', { ms: Date.now() - started, bytes: image.length });
            return image;
        } catch (_error) {
            throw failure(response.status, null, 'bad_image');
        }
    }

    return { generate };
}

module.exports = { createPatientImageProvider, PatientImageProviderError, ENDPOINT, MODEL, SIZE };
