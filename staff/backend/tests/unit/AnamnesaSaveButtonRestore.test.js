'use strict';

// The Private Clinic anamnesa save restores its button as soon as the anamnesa is saved,
// before the pregnancy step (which can open the "Lengkapi kehamilan sebelumnya" dialog).

const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(
    path.join(__dirname, '..', '..', '..', 'public', 'scripts', 'sunday-clinic', 'main.js'),
    'utf8'
);

describe('anamnesa save button', () => {
    test('is restored after the save and before the pregnancy step', () => {
        const saved = source.indexOf("this.showSuccess('Anamnesa berhasil disimpan!');");
        const pregnancy = source.indexOf('await window.PregnancyHistoryCard.runAfterSave(', saved);
        expect(saved).toBeGreaterThan(-1);
        expect(pregnancy).toBeGreaterThan(saved);
        const between = source.slice(saved, pregnancy);
        expect(between).toContain('btn.disabled = false;');
        expect(between).toContain("btn.innerHTML = '<i class=\"fas fa-save\"></i> Simpan';");
    });

    test('the duplicate-save guard is still released only in finally', () => {
        const start = source.indexOf("this.showSuccess('Anamnesa berhasil disimpan!');");
        const fin = source.indexOf('} finally {', start);
        expect(source.slice(start, fin)).not.toContain('this._savingAnamnesa = false');
        expect(source.slice(fin, fin + 80)).toContain('this._savingAnamnesa = false');
    });
});

describe('anamnesa save keeps the pasca_salin flag', () => {
    // Runs the real saveAnamnesa method with stubbed page helpers.
    async function savedData(anamnesa) {
        const from = source.indexOf('    async saveAnamnesa() {');
        const to = source.indexOf('    /**', from);
        const saveSection = jest.fn(async () => ({ success: true }));
        const state = { currentMrId: 'DRD1', recordData: { anamnesa } };
        const fields = { 'btn-update-anamnesa': {}, 'anamnesa-datetime': { value: '2026-12-13T09:00' }, 'anamnesa-hpht': { value: '' } };
        const app = new Function('window', 'document', 'stateManager', 'apiClient', 'MR_CATEGORIES', 'console',
            `return ({ ${source.slice(from, to)} });`)(
            { getToken: () => 'tok', showToast() {} }, { getElementById: id => fields[id] || null },
            { getState: () => state }, { saveSection }, { OBSTETRI: 'obstetri' }, { log() {}, warn() {}, error() {} }
        );
        Object.assign(app, { requireAccountPermission: async () => true, showSuccess() {}, showError(m) { throw new Error(m); },
            updateQueueStatusSafe: async () => {}, scheduleMetadataRefresh() {}, autoGenerateAndPersistDiagnosis: async () => {} });
        await app.saveAnamnesa();
        expect(saveSection).toHaveBeenCalledWith('DRD1', 'anamnesa', expect.any(Object));
        return saveSection.mock.calls[0][2];
    }

    test('sends it back when the loaded anamnesa has it, and only then', async () => {
        expect(await savedData({ pasca_salin: true })).toMatchObject({ pasca_salin: true, hpht: '' });
        expect(await savedData({})).not.toHaveProperty('pasca_salin');
        expect(await savedData(undefined)).not.toHaveProperty('pasca_salin');
    });
});
