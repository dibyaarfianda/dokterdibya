// Runs the test requests of Buat Gambar through the real OpenRouter API, eight at a time, with the live rules.
//   node scripts/check-patient-image-rules.js            all requests
//   node scripts/check-patient-image-rules.js K14 K14 R01  only these (repeat an id to run it again)
// Needs OPENROUTER_API_KEY (backend .env). Makes no picture and does not use the database.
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
    const ids = process.argv.slice(2);
    const queue = ids.length ? ids.map((id) => cases.find((item) => item.id === id)).filter(Boolean) : [...cases];
    const runOne = async (item) => {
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
    };
    await Promise.all(Array.from({ length: 8 }, async () => {
        while (queue.length) await runOne(queue.shift());
    }));
    results.sort((a, b) => a.id.localeCompare(b.id));
    const file = path.join(os.tmpdir(), `patient-image-rules-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(results, null, 1));
    const usd = (usage.input * 0.36 + usage.output * 0.4) / 1e6;
    console.log(`${results.length - wrong}/${results.length} statuses right; ${usage.calls} calls, ${usage.input} in, ${usage.output} out, about $${usd.toFixed(4)}; slowest ${usage.slowest} ms`);
    console.log('answers:', file);
    process.exitCode = wrong ? 1 : 0;
})();
