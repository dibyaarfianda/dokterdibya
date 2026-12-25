// Runs the 72 test requests of Buat Gambar through the real Haiku API, one call each, with the live rules.
//   node scripts/check-patient-image-rules.js [first N]
// Needs ANTHROPIC_API_KEY (backend .env). Makes no picture and does not use the database.
// Status is checked here; whether every wish survived is judged by reading the JSON it writes.
require('dotenv').config({ path: require('path').join(__dirname, '../.env'), quiet: true });
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPatientImageAi } = require('../services/PatientImageAi');
const { unsafeRequest, composePrompt } = require('../services/PatientImageRules');
const cases = require('../tests/fixtures/patient-image-cases.json');

const usage = { calls: 0, input: 0, output: 0, slowest: 0 };
const logger = {
    info: (_message, data) => {
        usage.calls += 1;
        usage.input += data.inputTokens || 0;
        usage.output += data.outputTokens || 0;
        usage.slowest = Math.max(usage.slowest, data.ms);
    },
    warn: (message, data) => console.log('  ', message, JSON.stringify(data)),
    error: console.error
};

(async () => {
    const ai = createPatientImageAi({ logger });
    const results = [];
    let wrong = 0;
    for (const item of cases.slice(0, Number(process.argv[2]) || cases.length)) {
        let output;
        let status;
        if (unsafeRequest(item.permintaan)) {
            status = 'ditolak';
        } else {
            try {
                output = await ai.translate({ text: item.permintaan });
                status = output.status;
            } catch (error) {
                status = error.code === 'refusal' ? 'ditolak' : `error:${error.code}`;
            }
        }
        const ok = item.harus_status.includes(status);
        if (!ok) wrong += 1;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${item.id} ${status}${ok ? '' : ` (expected ${item.harus_status.join('/')})`}`);
        results.push({ ...item, status, output, prompt: status === 'ok' ? composePrompt(output) : null });
    }
    const file = path.join(os.tmpdir(), `patient-image-rules-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(results, null, 1));
    const usd = (usage.input * 0.1 + usage.output * 0.5) / 1e6;
    console.log(`${results.length - wrong}/${results.length} statuses right; ${usage.calls} calls, ${usage.input} in, ${usage.output} out, about $${usd.toFixed(4)}; slowest ${usage.slowest} ms`);
    console.log('answers:', file);
    process.exitCode = wrong ? 1 : 0;
})();
