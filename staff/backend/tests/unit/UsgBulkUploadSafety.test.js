'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const AdmZip = require('adm-zip');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../services/r2Storage', () => ({ uploadFile: jest.fn(), getFileBuffer: jest.fn() }));
jest.mock('../../services/UsgClinicalPhotoService', () => ({ appendPhotos: jest.fn(), compensateUploaded: jest.fn() }));

const db = require('../../db');
const r2 = require('../../services/r2Storage');
const clinicalPhotos = require('../../services/UsgClinicalPhotoService');
const service = require('../../services/UsgBulkUploadService');
const { matchFolderName } = require('../../services/UsgBulkUploadMatchingService');

const patient = (n, full_name) => ({ patient_id: `P${n}`, full_name, mr_id: `DRD${n}`, mr_category: 'obstetri', scr_id: n });
const names = result => result.patients.map(row => row.full_name);

describe('matchFolderName: only a certain name is matched automatically', () => {
    test('a last name never wins over a near first name of the same day', () => {
        const result = matchFolderName('AMINAH', [patient(1, 'Sari Aminah'), patient(2, 'Amina Contoh'), patient(3, 'Bunga Contoh')]);
        expect(result.certain).toBe(false);
        expect(names(result)).toEqual(['Sari Aminah', 'Amina Contoh']);
    });

    test.each([
        ['a last name only', 'AMINAH', ['Sari Aminah']],
        ['a spelling that differs', 'ROKHMI', ['Rochmi Contoh']],
        ['two spellings of the same day', 'RISKY', ['Riski Contoh', 'Rizky Contoh']],
        ['an equal first name', 'DEVI', ['Devi Contoh', 'Devi Teladan']],
        ['a first name with a near rival', 'RISKA', ['Riska Contoh', 'Riski Contoh']],
        ['a two word name spelled differently', 'SARI AMINA', ['Sari Aminah']]
    ])('asks for %s', (_label, folder, list) => {
        const result = matchFolderName(folder, list.map((name, index) => patient(index + 1, name)));
        expect(result.certain).toBe(false);
        expect(names(result).sort()).toEqual([...list].sort());
    });

    test.each([
        ['NIA', 'Nia Eka Contoh', ['Kurnia Contoh', 'Nia Eka Contoh']],
        ['DEVI CONTOH', 'Devi Contoh', ['Devi Teladan', 'Devi Contoh']],
        ['SARI AMINAH', 'Sari Aminah', ['Amina Contoh', 'Sari Aminah']],
        ['DWI ULFA', 'Dwi Ulfa Contoh', ['Arik Dwi Teladan', 'Dwi Ulfa Contoh']]
    ])('matches %s without asking', (folder, expected, list) => {
        const result = matchFolderName(folder, list.map((name, index) => patient(index + 1, name)));
        expect(result.certain).toBe(true);
        expect(names(result)).toEqual([expected]);
    });

    test('no candidate stays no match', () => {
        expect(matchFolderName('GLADY', [patient(1, 'Olla Contoh')])).toEqual({ patients: [], certain: false });
    });
});

const DATE = '2026-12-06';
const preview = (folders, patients) => {
    db.query.mockResolvedValue([patients]);
    return service.previewFromZipEntries({
        entries: folders.map(name => ({ entryName: `06122026/${name}/a.jpg`, isDirectory: false, size: 4 })),
        date: DATE, hospital: 'klinik_private'
    });
};

describe('preview', () => {
    beforeEach(() => jest.clearAllMocks());

    test('an uncertain name is left for staff and the bot never uploads it', async () => {
        const result = await preview(['06122026-122128_NY. AMINAH'], [patient(1, 'Sari Aminah')]);
        expect(result.folders[0]).toMatchObject({ status: 'multiple_matches', selectedPatient: null });
        expect(result.folders[0].reason).toMatch(/pilih/i);
        expect(result.summary).toMatchObject({ uniqueMatches: 0, needsReview: 1 });
        expect(service.buildUniqueMappings(result.folders)).toEqual([]);
        expect(service.reviewFolders(result.folders)[0].reason).toBe(result.folders[0].reason);
    });

    test('two folders that match one patient are both left for staff', async () => {
        const result = await preview(['06122026-100000_NY. NIA', '06122026-110000_NY. NIA EKA', '06122026-120000_NY. SUCI'],
            [patient(1, 'Nia Eka Contoh'), patient(2, 'Suci Contoh')]);
        expect(result.folders.map(folder => folder.status)).toEqual(['multiple_matches', 'multiple_matches', 'matched']);
        expect(result.folders[0].reason).toMatch(/folder/i);
        expect(result.folders[0].selectedPatient).toBeNull();
        expect(service.buildUniqueMappings(result.folders).map(item => item.patient_id)).toEqual(['P2']);
    });
});

describe('execute', () => {
    const stored = new Map();
    let documents;
    const zipWith = files => {
        const zip = new AdmZip();
        for (const [name, body] of Object.entries(files)) zip.addFile(name, Buffer.from(body));
        return zip.toBuffer();
    };
    const mapping = (folderName, files, n = 1) => ({ folderName, patient_id: `P${n}`, mr_id: `DRD${n}`, scr_id: n,
        files: files.map(name => ({ name, path: `${folderName}/${name}` })) });
    const execute = (files, mappingsData, extra = {}) => service.executeFromZipBuffer({
        buffer: zipWith(files), mappingsData, date: DATE, hospital: 'klinik_private', originalFilename: 'x.zip', user: { id: 1, name: 'Dokter' }, ...extra });

    beforeEach(() => {
        jest.resetAllMocks();
        stored.clear();
        documents = [];
        let n = 0;
        r2.uploadFile.mockImplementation(async buffer => {
            const key = `usg-photos/new-${++n}.jpg`;
            stored.set(key, buffer);
            return { key, filename: `new-${n}.jpg` };
        });
        r2.getFileBuffer.mockImplementation(async key => {
            if (!stored.has(key)) throw new Error('missing');
            return stored.get(key);
        });
        clinicalPhotos.appendPhotos.mockImplementation(async ({ photos }) => {
            for (const photo of photos) documents.push({ file_path: photo.key, file_size: photo.size });
        });
        db.query.mockImplementation(async (sql, params) => {
            if (sql.includes('SELECT scr.id, scr.mr_id')) return [[{ id: params[0], mr_id: `DRD${params[0]}`, patient_id: params[1] }]];
            if (sql.includes('FROM patient_documents')) return [documents.filter(doc => params[2].includes(doc.file_size))];
            return [{ affectedRows: 1 }];
        });
    });

    test('uploading the same folder again saves nothing and does not notify', async () => {
        const files = { 'NIA/a.jpg': 'foto satu', 'NIA/b.jpg': 'foto dua!' };
        const first = await execute(files, [mapping('NIA', ['a.jpg', 'b.jpg'])]);
        expect(first.results[0]).toMatchObject({ status: 'success', photosUploaded: 2, duplicatesSkipped: 0 });
        const second = await execute(files, [mapping('NIA', ['a.jpg', 'b.jpg'])]);
        expect(second.results[0]).toMatchObject({ status: 'skipped', duplicatesSkipped: 2 });
        expect(second.results[0].reason).toMatch(/sudah ada/i);
        expect(second.summary).toEqual({ success: 0, skipped: 1, errors: 0 });
        expect(r2.uploadFile).toHaveBeenCalledTimes(2);
        expect(clinicalPhotos.appendPhotos).toHaveBeenCalledTimes(1);
    });

    test('a copy inside the folder is saved once and only new photos are added', async () => {
        await execute({ 'NIA/a.jpg': 'lama' }, [mapping('NIA', ['a.jpg'])]);
        const result = await execute({ 'NIA/a.jpg': 'lama', 'NIA/b.jpg': 'baru', 'NIA/c.jpg': 'baru' }, [mapping('NIA', ['a.jpg', 'b.jpg', 'c.jpg'])]);
        expect(result.results[0]).toMatchObject({ status: 'success', photosUploaded: 1, duplicatesSkipped: 2 });
        expect(documents).toHaveLength(2);
    });

    test('same size but different content is a new photo, and an unreadable old photo never blocks an upload', async () => {
        await execute({ 'NIA/a.jpg': 'aaaa' }, [mapping('NIA', ['a.jpg'])]);
        expect((await execute({ 'NIA/b.jpg': 'bbbb' }, [mapping('NIA', ['b.jpg'])])).results[0].photosUploaded).toBe(1);
        stored.clear();
        expect((await execute({ 'NIA/a.jpg': 'aaaa' }, [mapping('NIA', ['a.jpg'])])).results[0].photosUploaded).toBe(1);
    });

    test('two folders for one visit are refused until staff confirm', async () => {
        const files = { 'DEVI/a.jpg': 'satu', 'DEVI CONTOH/a.jpg': 'dua!' };
        const mappings = [mapping('DEVI', ['a.jpg']), mapping('DEVI CONTOH', ['a.jpg'])];
        await expect(execute(files, mappings)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('DEVI CONTOH') });
        expect(r2.uploadFile).not.toHaveBeenCalled();
        expect((await execute(files, mappings, { allowSharedPatient: true })).summary.success).toBe(2);
    });
});

describe('staff page', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/usg-bulk-upload.js'), 'utf8');

    test('groups folders that share one visit', () => {
        const context = vm.createContext({ window: { location: { hostname: 'x' } }, console });
        vm.runInContext(source.replace(/^import .*;\r?$/gm, '').replace(/export /g, ''), context);
        const shared = context.foldersSharingVisit([
            { folderName: 'DEVI', scr_id: '1', patientName: 'Devi Contoh' },
            { folderName: 'DEVI CONTOH', scr_id: '1', patientName: 'Devi Contoh' },
            { folderName: 'NIA', scr_id: '2', patientName: 'Nia' }
        ]);
        expect(JSON.parse(JSON.stringify(shared))).toEqual([{ patientName: 'Devi Contoh', folders: ['DEVI', 'DEVI CONTOH'] }]);
    });

    test('sends the confirmation only after staff agree', () => {
        expect(source).toMatch(/allowSharedPatient/);
        expect(source).toMatch(/duplicatesSkipped/);
    });

    test('choosing a patient also ticks the folder, so it is not left out silently', () => {
        expect(source).toMatch(/patient-select'\)\?\.addEventListener\('change'/);
    });
});
