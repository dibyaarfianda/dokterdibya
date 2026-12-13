/**
 * Auto-generate obstetric diagnosis text from anamnesa + USG data
 * Called after saveAnamnesa() and saveUSGExam()
 *
 * Output format:
 *   G5 P2112 30+6 T/H
 *   Letak Sungsang
 *   Bekas SC 2x
 */

/**
 * Pregnancy totals of this patient (set by pregnancy-history-card.js), or null when they are
 * absent, belong to another patient or have no gravida. Then the per-visit logic applies.
 */
function pregnancyTotalsFor(state) {
    const holder = (typeof window !== 'undefined' && window.__pregnancyHistoryTotals) || null;
    if (!holder || !holder.totals) return null;
    // stateManager stores recordData flat; the nested `record` form is a fallback.
    const data = (state && state.recordData) || {};
    const record = data.record || {};
    const patient = (state && state.patientData) || {};
    const patientId = data.patientId || data.patient_id || record.patientId || record.patient_id || patient.id || null;
    if (!patientId || String(holder.patient_id) !== String(patientId)) return null;
    return parseInt(holder.totals.gravida) > 0 ? holder : null;
}

export function generateObstetricDiagnosis(state) {
    const anamnesa = state.recordData?.anamnesa || {};
    const usg = state.recordData?.usg || {};
    const t3 = usg.trimester_3 || {};
    const t2 = usg.trimester_2 || {};
    const t1 = usg.trimester_1 || {};

    // Only the open tab tells the number of fetuses: the form pre-selects "Tunggal" on the others.
    // Measurements of a screening are entered on the trimester 2 tab, so twins on either tab count.
    const activeTab = { first: t1, second: t2, screening: t2, third: t3 }[usg.current_trimester];
    const twinScreening = usg.current_trimester === 'screening' && usg.screening?.fetus_count === 'multiple';
    const fetusCount = activeTab
        ? (twinScreening ? 'multiple' : activeTab.fetus_count || activeTab.embryo_count)
        : (t3.fetus_count || t2.fetus_count || t1.embryo_count);

    // --- GPAPAL ---
    const rp = anamnesa.riwayat_persalinan;
    let gravida, aterm, preterm, abortusCount, living;

    const pregnancyTotals = pregnancyTotalsFor(state);

    if (pregnancyTotals) {
        const t = pregnancyTotals.totals;
        gravida = parseInt(t.gravida) || 0;
        preterm = parseInt(t.preterm) || 0;
        aterm = t.aterm !== undefined ? (parseInt(t.aterm) || 0) : Math.max((parseInt(t.para) || 0) - preterm, 0);
        abortusCount = parseInt(t.abortus) || 0;
        living = parseInt(t.anak_hidup) || 0;
    } else if (Array.isArray(rp) && rp.length > 0) {
        aterm = rp.filter(e => e.type === 'DELIVERY' && e.persalinan === 'Aterm').length;
        preterm = rp.filter(e => e.type === 'DELIVERY' && e.persalinan === 'Preterm').length;
        abortusCount = rp.filter(e => e.type === 'ABORTUS').length;
        living = parseInt(anamnesa.anak_hidup) || 0;
        gravida = parseInt(anamnesa.gravida) || 0;
    } else {
        // Fallback: legacy fields, treat all para as aterm
        aterm = parseInt(anamnesa.para) || 0;
        preterm = 0;
        abortusCount = parseInt(anamnesa.abortus) || 0;
        living = parseInt(anamnesa.anak_hidup) || 0;
        gravida = parseInt(anamnesa.gravida) || 0;
    }

    if (!gravida) return null;

    const isPrimigravida = gravida === 1 && aterm === 0 && preterm === 0 && abortusCount === 0 && living === 0;
    const parityStr = isPrimigravida ? 'Primigravida' : `G${gravida} P${aterm}${preterm}${abortusCount}${living}`;

    // --- Gestational Age (optional — omitted if no HPHT) ---
    let gaStr = '';
    const gaMatch = (anamnesa.usia_kehamilan || '').match(/(\d+)\s*minggu\s*(\d+)\s*hari/);
    if (gaMatch) {
        const weeks = parseInt(gaMatch[1]);
        const days = parseInt(gaMatch[2]);
        const fetusStr = fetusCount === 'multiple' ? 'G/H/H' : 'T/H';
        gaStr = ` ${weeks}+${days} ${fetusStr}`;
    }

    // --- Line 1 ---
    const lines = [parityStr + gaStr];

    // --- Line 2: Presentation (if USG has data) ---
    const presentationLabels = { cephalic: 'Letak Kepala', breech: 'Letak Sungsang', shoulder: 'Letak Lintang' };
    let presentationStr = '';
    if (fetusCount === 'multiple') {
        const fetuses = (activeTab || t3.fetuses && t3 || t2).fetuses || {};
        presentationStr = ['a', 'b']
            .filter(key => presentationLabels[fetuses[key]?.presentation])
            .map(key => `Janin ${key.toUpperCase()} ${presentationLabels[fetuses[key].presentation]}`)
            .join(', ');
    } else {
        const fetusLie = t3.fetus_lie || t2.fetus_lie;
        presentationStr = presentationLabels[t3.presentation || t2.presentation]
            || (fetusLie === 'transverse' ? 'Letak Lintang' : '');
    }

    if (presentationStr) lines.push(presentationStr);

    // --- Line 3: Previous C-section marker from obstetric history ---
    let previousScCount = 0;
    if (pregnancyTotals) {
        previousScCount = parseInt(pregnancyTotals.sc_count) || 0;
    } else if (Array.isArray(rp) && rp.length > 0) {
        previousScCount = rp.filter((entry) => {
            if (!entry || entry.type !== 'DELIVERY') return false;
            const method = String(entry.metode_persalinan || '').toLowerCase();
            return method.includes('sc') || method.includes('caesar');
        }).length;
    }

    if (previousScCount > 0) {
        lines.push(previousScCount === 1 ? 'Bekas SC' : `Bekas SC ${previousScCount}x`);
    }

    return lines.join('\n');
}
