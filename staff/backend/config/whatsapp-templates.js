// Meta WhatsApp template registry. Names/param order must match the templates
// approved in WhatsApp Manager (see spec section 6).
const WHATSAPP_TEMPLATES = Object.freeze({
    janji_h1: Object.freeze({
        name: 'janji_h1',
        language: 'id',
        params: Object.freeze(['nama', 'tanggal', 'jam'])
    }),
    janji_belum_konfirmasi: Object.freeze({
        name: 'janji_belum_konfirmasi',
        language: 'id',
        params: Object.freeze(['nama', 'jam'])
    }),
    kontrol_h3: Object.freeze({
        name: 'kontrol_h3',
        language: 'id',
        params: Object.freeze(['nama', 'tanggal'])
    }),
    tagihan_terbit: Object.freeze({
        name: 'tagihan_terbit',
        language: 'id',
        params: Object.freeze(['nama'])
    }),
    jadwal_batal: Object.freeze({
        name: 'jadwal_batal',
        language: 'id',
        params: Object.freeze(['nama', 'tanggal'])
    }),
    konfirmasi_hadir: Object.freeze({
        name: 'konfirmasi_hadir',
        language: 'id',
        params: Object.freeze(['nama', 'jam'])
    }),
    pengumuman_klinik: Object.freeze({
        name: 'pengumuman_klinik',
        language: 'id',
        params: Object.freeze(['nama', 'judul'])
    }),
    // Tanya Dokter question or patient follow-up, sent to the DOCTOR's phone (not to a patient).
    tanya_dokter_baru: Object.freeze({
        name: 'tanya_dokter_baru',
        language: 'id',
        params: Object.freeze(['nama', 'kode', 'pertanyaan'])
    })
});

// Meta rejects template parameters with line breaks, tabs or 4+ spaces.
function sanitizeParam(text, max) {
    const clean = (text === undefined || text === null ? '' : String(text))
        .replace(/\s+/g, ' ')
        .trim();
    const chars = Array.from(clean);
    return chars.length > max ? chars.slice(0, max).join('') : clean;
}

// "test_" prefix is stripped so test sends use the same template but a distinct
// purpose (and therefore a distinct idempotency key).
function resolveTemplate(purpose) {
    if (typeof purpose !== 'string') return null;
    const base = purpose.replace(/^test_/, '');
    return Object.prototype.hasOwnProperty.call(WHATSAPP_TEMPLATES, base)
        ? WHATSAPP_TEMPLATES[base]
        : null;
}

function buildBodyComponents(template, values = {}) {
    const parameters = template.params.map((key) => {
        const raw = values[key];
        const text = raw === undefined || raw === null ? '' : String(raw).trim();
        if (!text) throw new Error(`missing_param:${key}`);
        return { type: 'text', text };
    });
    return [{ type: 'body', parameters }];
}

module.exports = { WHATSAPP_TEMPLATES, resolveTemplate, buildBodyComponents, sanitizeParam };
