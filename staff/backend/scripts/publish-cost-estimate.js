// Same action as "Terbitkan ke Portal" on the staff page; run only after the clinician approved the draft.
require('dotenv').config({ quiet: true });
const db = require('../db');
const crypto = require('crypto');
const { publishDraft } = require('../services/EstimasiBiayaPublish');
(async () => {
    try {
        const { draft } = await publishDraft();
        console.log(JSON.stringify({ published: true, fingerprint: crypto.createHash('sha256').update(JSON.stringify(draft)).digest('hex'), trimesters: Object.keys(draft.trimesters) }));
    } catch (error) { console.error(error.message); process.exitCode = 1; }
    finally { await db.end(); }
})();
