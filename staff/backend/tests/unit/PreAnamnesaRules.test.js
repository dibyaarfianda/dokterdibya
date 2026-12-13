const rules = require('../../services/PreAnamnesaRules');
const { COMPLAINTS, BASELINE, STORY_MAX } = require('../../constants/preAnamnesaCatalog');

const { sanitize, buildQuestions, missing, dangerFlags, progress, buildProposal } = rules;

const keysOf = res => res.questions.map(q => q.key);
const field = (proposal, groupCode, ermKey) => {
    const g = proposal.groups.find(x => x.code === groupCode);
    return g && g.fields.find(f => f.erm_key === ermKey);
};
const allFields = proposal => proposal.groups.flatMap(g => g.fields);

describe('PreAnamnesaRules', () => {
    describe('sanitize', () => {
        test('drops unknown complaint codes, keys and option values', () => {
            const out = sanitize({
                category: 'obstetri',
                input: {
                    complaints: ['perdarahan', 'bukan_ada', 'perdarahan'],
                    answers: { sejak: '1_3_hari', jumlah: 'dewa', old_removed_key: 'x', alergi_obat: 'Penisilin' },
                    story: 'halo'
                }
            });
            expect(out.complaints).toEqual(['perdarahan']);
            expect(out.answers).toEqual({ sejak: '1_3_hari', alergi_obat: 'Penisilin' });
            expect(out.story).toBe('halo');
        });

        test('own words in "Lainnya" may be as long as the story', () => {
            const out = sanitize({ category: 'obstetri', input: { complaints: ['lainnya'], answers: { lainnya_detail: 'a'.repeat(12000) } } });
            expect(out.answers.lainnya_detail).toHaveLength(STORY_MAX);
        });

        test.each(['obstetri', 'gyn_repro', 'gyn_special'])('own words become keluhan_utama (%s)', category => {
            const own = (complaints, story) => buildProposal({
                visitCategory: category, bookingCategory: category, complaints,
                answers: { lainnya_detail: 'Perut sebah' }, story, known: {}
            });
            const main = p => p.groups.find(g => g.code === 'keluhan').fields.find(f => f.erm_key === 'keluhan_utama').value;
            const cerita = own(['cerita'], 'Sudah dua minggu pusing');
            expect(main(cerita)).toBe('Sudah dua minggu pusing');
            expect(cerita.story).toBe('');
            expect(main(own(['lainnya', 'cerita'], 'Sudah dua minggu pusing'))).toBe('Perut sebah\nSudah dua minggu pusing');
            const extra = own(['lainnya'], 'Tambahan saja');
            expect(main(extra)).toBe('Perut sebah');
            expect(extra.story).toBe('Tambahan saja');
        });

        test('cuts story to STORY_MAX and text to 500, clamps numbers', () => {
            const out = sanitize({
                category: 'obstetri',
                input: {
                    complaints: [],
                    answers: { alergi_obat: 'a'.repeat(900), usia_menarche: 99, siklus_hari: '5', gravida: 'tidak_tahu', para: 'abc' },
                    story: 'b'.repeat(12000)
                }
            });
            expect(out.story).toHaveLength(STORY_MAX);
            expect(out.story).toHaveLength(10000);
            expect(out.answers.alergi_obat).toHaveLength(500);
            expect(out.answers.usia_menarche).toBe(20);
            expect(out.answers.siklus_hari).toBe(10);
            expect(out.answers.gravida).toBe('tidak_tahu');
            expect(out.answers).not.toHaveProperty('para');
        });

        test('hpht accepts a real date or lupa only', () => {
            const ok = sanitize({ category: 'obstetri', input: { answers: { hpht: '2026-09-02' } } });
            expect(ok.answers.hpht).toBe('2026-09-02');
            expect(sanitize({ category: 'obstetri', input: { answers: { hpht: 'lupa' } } }).answers.hpht).toBe('lupa');
            expect(sanitize({ category: 'obstetri', input: { answers: { hpht: '2026-02-31' } } }).answers).toEqual({});
            expect(sanitize({ category: 'obstetri', input: { answers: { hpht: 'kemarin' } } }).answers).toEqual({});
        });

        test('multi keeps valid values and a way-out value stands alone', () => {
            const out = sanitize({
                category: 'obstetri',
                input: { answers: { penyakit: ['asma', 'x', 'tidak_ada'], keluarga: ['diabetes', 'jantung', 'diabetes'] } }
            });
            expect(out.answers.penyakit).toEqual(['tidak_ada']);
            expect(out.answers.keluarga).toEqual(['diabetes', 'jantung']);
        });

        test('kehamilan_sebelumnya: 15 rows, only the spec fields', () => {
            const row = {
                outcome: 'lahir_hidup', year: 2020, term: 'aterm', delivery_method: 'sesar', kuretase: 'ya',
                babies: [{ weight_g: 3100, sex: 'L', alive: false, nama: 'x' }], extra: 'drop me'
            };
            const rows = Array.from({ length: 20 }, () => ({ ...row }));
            const out = sanitize({ category: 'obstetri', input: { answers: { kehamilan_sebelumnya: rows } } });
            const list = out.answers.kehamilan_sebelumnya;
            expect(list).toHaveLength(15);
            expect(list[0]).toEqual({
                outcome: 'lahir_hidup', year: 2020, term: 'aterm', delivery_method: 'sesar',
                babies: [{ weight_g: 3100, sex: 'L' }]
            });
        });

        test('kehamilan_sebelumnya: invalid rows and values are dropped, weight clamped', () => {
            const out = sanitize({
                category: 'obstetri',
                input: {
                    answers: {
                        kehamilan_sebelumnya: [
                            { outcome: 'hilang', year: 2020 },
                            { outcome: 'abortus', year: 2021, kuretase: 'ya', term: 'aterm' },
                            { outcome: 'lahir_hidup', year: 1800, term: 'xx', delivery_method: 'normal', babies: [{ weight_g: 99999, sex: 'Z' }] }
                        ]
                    }
                }
            });
            expect(out.answers.kehamilan_sebelumnya).toEqual([
                { outcome: 'abortus', year: 2021, kuretase: 'ya' },
                { outcome: 'lahir_hidup', delivery_method: 'normal', babies: [{ weight_g: 6000 }] }
            ]);
        });

        test('unknown category throws', () => {
            expect(() => sanitize({ category: 'x', input: {} })).toThrow();
        });

        test('does not mutate the catalog', () => {
            const before = JSON.stringify(BASELINE) + JSON.stringify(COMPLAINTS);
            sanitize({ category: 'obstetri', input: { complaints: ['perdarahan'], answers: { penyakit: ['asma'] } } });
            buildQuestions({ category: 'obstetri', complaints: ['perdarahan'], known: {} });
            expect(JSON.stringify(BASELINE) + JSON.stringify(COMPLAINTS)).toBe(before);
        });
    });

    describe('buildQuestions', () => {
        test('shared since-when key is asked once', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: ['perdarahan', 'nyeri_perut'], known: { is_returning: true, ongoing_hpht: '2026-07-01' } });
            const keys = keysOf(res);
            expect(keys.filter(k => k === 'sejak')).toHaveLength(1);
            expect(keys).toEqual(['sejak', 'jenis_darah', 'jumlah', 'nyeri_perut_ikut', 'pola_nyeri', 'lokasi_nyeri']);
            res.questions.forEach(q => expect(q.section).toBe('complaint'));
        });

        test('keeps the catalog order, not the order the complaints were picked', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: ['nyeri_perut', 'perdarahan'], known: { is_returning: true, ongoing_hpht: '2026-07-01' } });
            expect(keysOf(res)).toEqual(['sejak', 'jenis_darah', 'jumlah', 'nyeri_perut_ikut', 'pola_nyeri', 'lokasi_nyeri']);
        });

        test('complaint options come from the catalog', () => {
            const res = buildQuestions({ category: 'gyn_repro', complaints: [], known: { is_returning: true } });
            expect(res.complaint_options.map(c => c.code)).toEqual(COMPLAINTS.gyn_repro.map(c => c.code));
            expect(res.complaint_options[0]).toEqual({ code: 'belum_pernah_hamil', label: 'Ingin hamil, belum pernah hamil' });
            expect(keysOf(res)).toEqual(['hpht']); // gyn always asks the last period
        });

        test('a new patient is asked baseline questions after the complaint ones', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: ['gerakan_janin'], known: {} });
            const sections = res.questions.map(q => q.section);
            expect(sections[0]).toBe('complaint');
            expect(sections.lastIndexOf('complaint')).toBeLessThan(sections.indexOf('baseline'));
            expect(keysOf(res)).toEqual(expect.arrayContaining(['sejak_gerak', 'hpht', 'gravida', 'alergi_obat']));
            expect(keysOf(res)).not.toContain('durasi_haid');
        });

        test('known values are not asked again', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: [], known: { values: { alergi_obat: '-', siklus_hari: 28 } } });
            expect(keysOf(res)).not.toContain('alergi_obat');
            expect(keysOf(res)).not.toContain('siklus_hari');
            expect(keysOf(res)).toContain('alergi_makanan');
        });

        test('returning patient with an ongoing pregnancy row: obstetri asks only complaint questions', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: ['mual_muntah'], known: { is_returning: true, ongoing_hpht: '2026-07-01' } });
            expect(res.questions.every(q => q.section === 'complaint')).toBe(true);
        });

        test('returning patient: gyn asks complaint questions plus hpht (even if hpht is known)', () => {
            const res = buildQuestions({
                category: 'gyn_special', complaints: ['keputihan'],
                known: { is_returning: true, values: { hpht: '2026-01-01' } }
            });
            expect(keysOf(res)).toEqual(['sejak', 'warna_keputihan', 'gatal_bau', 'hpht']);
            expect(res.questions.find(q => q.key === 'hpht').section).toBe('baseline');
        });

        test('pregnancy rows remove gravida/para/abortus/anak_hidup/kehamilan_sebelumnya', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: [], known: { has_pregnancy_rows: true } });
            const keys = keysOf(res);
            ['gravida', 'para', 'abortus', 'anak_hidup', 'kehamilan_sebelumnya'].forEach(k => expect(keys).not.toContain(k));
            expect(keys).toContain('hpht');
        });

        test('obstetri hpht is omitted when an ongoing pregnancy has one', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: [], known: { ongoing_hpht: '2026-07-01' } });
            expect(keysOf(res)).not.toContain('hpht');
            const gyn = buildQuestions({ category: 'gyn_repro', complaints: [], known: { ongoing_hpht: '2026-07-01' } });
            expect(keysOf(gyn)).toContain('hpht');
        });

        test('dependent questions appear only when their parent answer asks for them', () => {
            const base = { category: 'obstetri', complaints: [], known: {} };
            const without = keysOf(buildQuestions({ ...base, answers: {} }));
            ['ektopik_ke', 'kb_gagal_jenis', 'penyakit_lain', 'keluarga_lain', 'kehamilan_sebelumnya'].forEach(k =>
                expect(without).not.toContain(k));
            const withYes = keysOf(buildQuestions({
                ...base,
                answers: { ektopik: 'ya', kb_gagal: 'ya', penyakit: ['asma', 'lainnya'], keluarga: ['lainnya'], gravida: 3 }
            }));
            ['ektopik_ke', 'kb_gagal_jenis', 'penyakit_lain', 'keluarga_lain', 'kehamilan_sebelumnya'].forEach(k =>
                expect(withYes).toContain(k));
            const gravida1 = keysOf(buildQuestions({ ...base, answers: { gravida: 1 } }));
            expect(gravida1).not.toContain('kehamilan_sebelumnya');
        });

        test('hasil_skrining appears after one screening answer is ya (gyn)', () => {
            const base = { category: 'gyn_special', complaints: [], known: {} };
            expect(keysOf(buildQuestions({ ...base, answers: { skrining_iva: 'tidak' } }))).not.toContain('hasil_skrining');
            expect(keysOf(buildQuestions({ ...base, answers: { skrining_papsmear: 'ya' } }))).toContain('hasil_skrining');
        });

        test('a known parent value also unlocks the dependent question', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: [], known: { values: { ektopik: 'ya' } }, answers: {} });
            expect(keysOf(res)).toContain('ektopik_ke');
            expect(keysOf(res)).not.toContain('ektopik');
        });

        test('question shape carries what the page needs', () => {
            const res = buildQuestions({ category: 'obstetri', complaints: ['perdarahan'], known: {} });
            const sejak = res.questions.find(q => q.key === 'sejak');
            expect(sejak).toMatchObject({ type: 'choice', section: 'complaint' });
            expect(sejak.options[0]).toEqual({ value: 'hari_ini', label: 'Mulai hari ini' });
            const menarche = res.questions.find(q => q.key === 'usia_menarche');
            expect(menarche).toMatchObject({ type: 'number', min: 7, max: 20, unknown_label: 'Tidak tahu', section: 'baseline' });
            const alergi = res.questions.find(q => q.key === 'alergi_obat');
            expect(alergi.empty_label).toBe('Tidak ada');
            const hpht = res.questions.find(q => q.key === 'hpht');
            expect(hpht.unknown_label).toBe('Lupa');
        });

        test('removed keys and options in stored answers are ignored', () => {
            const res = buildQuestions({
                category: 'obstetri', complaints: ['perdarahan', 'gone'], known: {},
                answers: { old_removed_key: 'x', ektopik: 'mungkin', penyakit: ['lainnya_dulu'] }
            });
            expect(keysOf(res)).not.toContain('ektopik_ke');
            expect(keysOf(res)).not.toContain('penyakit_lain');
        });
    });

    describe('missing and progress', () => {
        // Returning obstetri patient with an ongoing pregnancy row: only complaint questions (ruling R19).
        const known = { is_returning: true, ongoing_hpht: '2026-07-01' };

        test('no complaint', () => {
            expect(missing({ category: 'obstetri', complaints: [], answers: {}, story: '', known })).toEqual(['complaints']);
        });

        test('cerita needs a story of 10 characters', () => {
            expect(missing({ category: 'obstetri', complaints: ['cerita'], answers: {}, story: 'pendek', known })).toEqual(['story']);
            expect(missing({ category: 'obstetri', complaints: ['cerita'], answers: {}, story: ' 1234567890 ', known })).toEqual([]);
        });

        test('one unanswered shown question is reported by key, in order', () => {
            const answers = { sejak: '1_3_hari', jenis_darah: 'flek', nyeri_perut_ikut: 'ya' };
            expect(missing({ category: 'obstetri', complaints: ['perdarahan'], answers, story: '', known })).toEqual(['jumlah']);
        });

        test('all answered gives []', () => {
            const answers = { sejak: '1_3_hari', jenis_darah: 'flek', jumlah: 'sedikit', nyeri_perut_ikut: 'tidak' };
            expect(missing({ category: 'obstetri', complaints: ['perdarahan'], answers, story: '', known })).toEqual([]);
        });

        test('way-out answers count as answered; an empty list for kehamilan_sebelumnya too', () => {
            const answers = {
                sejak: 'tidak_tahu', jenis_darah: 'tidak_tahu', jumlah: 'tidak_tahu', nyeri_perut_ikut: 'tidak'
            };
            expect(missing({ category: 'obstetri', complaints: ['perdarahan'], answers, story: '', known })).toEqual([]);
            const m = missing({ category: 'obstetri', complaints: ['kontrol_rutin'], answers: { gravida: 2 }, story: '', known: {} });
            expect(m).toContain('kehamilan_sebelumnya');
            const m2 = missing({
                category: 'obstetri', complaints: ['kontrol_rutin'], answers: { gravida: 2, kehamilan_sebelumnya: [] }, story: '', known: {}
            });
            expect(m2).not.toContain('kehamilan_sebelumnya');
        });

        test('unshown dependent questions never count', () => {
            const m = missing({ category: 'obstetri', complaints: ['kontrol_rutin'], answers: {}, story: '', known: {} });
            ['ektopik_ke', 'kb_gagal_jenis', 'penyakit_lain', 'keluarga_lain', 'kehamilan_sebelumnya'].forEach(k =>
                expect(m).not.toContain(k));
        });

        test('stale answers do not count as answers', () => {
            const m = missing({
                category: 'obstetri', complaints: ['perdarahan'],
                answers: { sejak: 'dulu_sekali', old_removed_key: 'x', jenis_darah: 'flek', jumlah: 'sedikit', nyeri_perut_ikut: 'ya' },
                story: '', known
            });
            expect(m).toEqual(['sejak']);
        });

        test('progress counts the complaint step, shown questions and the story', () => {
            const none = progress({ category: 'obstetri', complaints: [], answers: {}, story: '', known });
            expect(none).toEqual({ done: 0, total: 1 });
            const some = progress({
                category: 'obstetri', complaints: ['perdarahan'],
                answers: { sejak: '1_3_hari', old_removed_key: 'x', jumlah: 'dewa' }, story: '', known
            });
            expect(some).toEqual({ done: 2, total: 5 });
            const cerita = progress({ category: 'obstetri', complaints: ['cerita'], answers: {}, story: 'cerita yang cukup panjang', known });
            expect(cerita).toEqual({ done: 2, total: 2 });
        });
    });

    test('the keluhan summary says the same text once', () => {
        const p = buildProposal({ visitCategory: 'obstetri', bookingCategory: 'obstetri', complaints: ['kontrol_rutin'], answers: {}, story: '', known: {} });
        const keluhan = p.groups.find(g => g.code === 'keluhan');
        expect(keluhan.fields.length).toBe(2);
        expect(keluhan.summary).toBe('Kontrol rutin, tidak ada keluhan');
    });

    describe('buildProposal danger shape', () => {
        test('danger option: label is the question, answer is the patient danger option', () => {
            const p = buildProposal({
                visitCategory: 'obstetri', bookingCategory: 'obstetri', complaints: ['mual_muntah'],
                answers: { bisa_makan_minum: 'tidak_bisa' }, known: {}, story: ''
            });
            expect(p.danger).toEqual([{ key: 'bisa_makan_minum', label: 'Apakah masih bisa makan dan minum?', answer: 'Tidak bisa sama sekali' }]);
        });
        test('danger_any question uses the sejak text', () => {
            const p = buildProposal({
                visitCategory: 'obstetri', bookingCategory: 'obstetri', complaints: ['gerakan_janin'],
                answers: { sejak_gerak: 'hari_ini' }, known: {}, story: ''
            });
            expect(p.danger).toHaveLength(1);
            expect(p.danger[0].key).toBe('sejak_gerak');
            expect(p.danger[0].label).toBe('Sejak kapan gerakan janin terasa berkurang?');
            expect(p.danger[0].answer).toMatch(/hari ini/i);
        });
    });

    describe('dangerFlags', () => {
        test('gerakan_janin flags on any answer', () => {
            expect(dangerFlags({ category: 'obstetri', complaints: ['gerakan_janin'], answers: { sejak_gerak: 'hari_ini' } }))
                .toEqual(['sejak_gerak']);
            expect(dangerFlags({ category: 'obstetri', complaints: ['gerakan_janin'], answers: { sejak_gerak: 'tidak_tahu' } }))
                .toEqual(['sejak_gerak']);
            expect(dangerFlags({ category: 'obstetri', complaints: ['gerakan_janin'], answers: {} })).toEqual([]);
        });

        test('perdarahan banyak flags jumlah', () => {
            expect(dangerFlags({ category: 'obstetri', complaints: ['perdarahan'], answers: { jumlah: 'banyak' } })).toEqual(['jumlah']);
            expect(dangerFlags({ category: 'obstetri', complaints: ['perdarahan'], answers: { jumlah: 'sedikit' } })).toEqual([]);
        });

        test('multi answer with a danger option flags the question', () => {
            expect(dangerFlags({
                category: 'obstetri', complaints: ['pusing_bengkak'], answers: { keluhan_pusing: ['pusing', 'pandangan_kabur'] }
            })).toEqual(['keluhan_pusing']);
        });

        test('empty for kontrol_rutin, and for an answer of an unpicked complaint', () => {
            expect(dangerFlags({ category: 'obstetri', complaints: ['kontrol_rutin'], answers: { jumlah: 'banyak' } })).toEqual([]);
        });
    });

    describe('buildProposal', () => {
        const base = { visitCategory: 'obstetri', bookingCategory: 'obstetri', complaints: [], answers: {}, known: { is_returning: false }, story: '' };

        test('hpht lupa: no hpht field, haid summary says so', () => {
            const p = buildProposal({ ...base, answers: { hpht: 'lupa', siklus_hari: 28 } });
            expect(allFields(p).some(f => f.erm_key === 'hpht')).toBe(false);
            const haid = p.groups.find(g => g.code === 'haid');
            expect(haid.summary).toContain('Haid terakhir: pasien lupa');
            expect(field(p, 'haid', 'lama_siklus')).toBeTruthy();
        });

        test('hpht date becomes a field', () => {
            const p = buildProposal({ ...base, answers: { hpht: '2026-09-02' } });
            expect(field(p, 'haid', 'hpht')).toMatchObject({ value: '2026-09-02', display: '02/09/2026', source: 'patient' });
            expect(p.groups.find(g => g.code === 'haid').summary).toContain('02/09/2026');
        });

        test('returning patient: known values land in data_lama with origin', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special',
                known: { is_returning: true, values: { kb: 'iud' }, origins: { kb: 'anamnesa 2026-10-02' } }
            });
            const g = p.groups.find(x => x.code === 'data_lama');
            expect(g.label).toBe('Data kunjungan sebelumnya');
            expect(g.fields).toEqual([expect.objectContaining({
                erm_key: 'metode_kb', value: 'iud', source: 'previous', origin: 'anamnesa 2026-10-02'
            })]);
        });

        test('a key answered this time is not repeated in data_lama; ongoing hpht is proposed', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro',
                answers: { hpht: '2026-09-02' },
                known: { is_returning: true, ongoing_hpht: '2026-07-01', values: { siklus_hari: 30 }, origins: { siklus_hari: 'anamnesa 2026-10-02' } }
            });
            const lama = p.groups.find(x => x.code === 'data_lama');
            expect(lama.fields.map(f => f.erm_key)).toEqual(['siklus_mens']);
            const o = buildProposal({ ...base, known: { ongoing_hpht: '2026-07-01' } });
            expect(field(o, 'data_lama', 'hpht')).toMatchObject({ value: '2026-07-01', source: 'previous', origin: 'data kehamilan' });
        });

        test('conversions: cycle, menarche, kb, kb_gagal, ektopik', () => {
            const answers = {
                siklus_hari: 28, usia_menarche: 12, kb: 'suntik_3bln', kb_gagal: 'ya', ektopik: 'ya', ektopik_ke: 2,
                gravida: 3, siklus_teratur: 'tidak', alergi_obat: '-'
            };
            const ob = buildProposal({ ...base, answers });
            expect(field(ob, 'haid', 'lama_siklus')).toMatchObject({ value: '28 hari' });
            expect(field(ob, 'haid', 'usia_menarche')).toMatchObject({ value: '12 tahun' });
            expect(field(ob, 'haid', 'siklus_teratur')).toMatchObject({ value: 'Tidak' });
            expect(field(ob, 'kb_alergi', 'metode_kb_terakhir')).toMatchObject({ value: 'Suntik 3 Bulan' });
            expect(field(ob, 'kb_alergi', 'kegagalan_kb')).toMatchObject({ value: 'Ya' });
            expect(field(ob, 'riwayat', 'riwayat_ektopik')).toMatchObject({ value: 'Pernah' });
            expect(field(ob, 'riwayat', 'ektopik_kehamilan_ke')).toMatchObject({ value: '2' });
            expect(field(ob, 'riwayat', 'gravida')).toMatchObject({ value: '3' });
            expect(field(ob, 'kb_alergi', 'alergi_obat')).toMatchObject({ value: '-' });

            const gy = buildProposal({ ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special', answers });
            expect(field(gy, 'haid', 'siklus_mens')).toMatchObject({ value: '28' });
            expect(field(gy, 'haid', 'usia_menarche')).toMatchObject({ value: '12' });
            expect(field(gy, 'kb_alergi', 'metode_kb')).toMatchObject({ value: 'suntik_3bln' });
            expect(field(gy, 'kb_alergi', 'kegagalan_kb')).toMatchObject({ value: 'ya' });
            expect(allFields(gy).some(f => f.erm_key === 'riwayat_ektopik')).toBe(false);
        });

        test('way-out values: tidak_tahu gives no field, tidak_ada/- gives "-" for text', () => {
            const p = buildProposal({
                ...base,
                answers: { usia_menarche: 'tidak_tahu', kb: 'tidak_tahu', alergi_makanan: '-', penyakit: ['tidak_ada'], keluarga: ['tidak_tahu'] }
            });
            const keys = allFields(p).map(f => f.erm_key);
            expect(keys).not.toContain('usia_menarche');
            expect(keys).not.toContain('metode_kb_terakhir');
            expect(keys).not.toContain('riwayat_keluarga');
            expect(field(p, 'kb_alergi', 'alergi_makanan').value).toBe('-');
            expect(field(p, 'penyakit', 'detail_riwayat_penyakit').value).toBe('-');
        });

        test('penyakit and penyakit_lain merge into one value', () => {
            const p = buildProposal({
                ...base, answers: { penyakit: ['hipertensi', 'asma', 'lainnya'], penyakit_lain: 'migrain' }
            });
            const fields = p.groups.find(g => g.code === 'penyakit').fields.filter(f => f.erm_key === 'detail_riwayat_penyakit');
            expect(fields).toHaveLength(1);
            expect(fields[0].value).toBe('Tekanan darah tinggi, Asma, migrain');
            const onlyLain = buildProposal({ ...base, answers: { keluarga: ['lainnya'], keluarga_lain: '-' } });
            expect(field(onlyLain, 'penyakit', 'riwayat_keluarga').value).toBe('-');
        });

        test('gyn checkbox questions become booleans', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special',
                answers: { riwayat_kista: 'ya', riwayat_mioma: 'tidak', jumlah_haid: 'banyak', nyeri_haid: 'ringan' }
            });
            expect(field(p, 'riwayat', 'riwayat_kista').value).toBe(true);
            expect(field(p, 'riwayat', 'riwayat_mioma').value).toBe(false);
            expect(field(p, 'haid', 'jumlah_perdarahan').value).toBe('banyak');
            expect(field(p, 'haid', 'dismenore').value).toBe('ringan');
        });

        test('obstetri sentence goes to riwayat_kehamilan_saat_ini, label + sejak to keluhan_utama', () => {
            const p = buildProposal({
                ...base, complaints: ['perdarahan'],
                answers: { sejak: '1_3_hari', jumlah: 'banyak', nyeri_perut_ikut: 'ya' }
            });
            const riwayat = field(p, 'keluhan', 'riwayat_kehamilan_saat_ini');
            expect(riwayat.value).toContain('Perdarahan sejak 1 sampai 3 hari, jumlah banyak, disertai nyeri perut');
            expect(riwayat.value).not.toContain('berupa');
            expect(field(p, 'keluhan', 'keluhan_utama').value).toBe('Perdarahan / flek sejak 1 sampai 3 hari');
            expect(p.danger.map(d => d.key)).toEqual(['jumlah']);
        });

        test('answers of an unanswered question never leave a dangling bracket', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', complaints: ['ingin_hamil_lagi'],
                answers: { lama_mencoba: '6_12_bulan', periksa_promil: 'ya' }
            });
            const catatan = field(p, 'keluhan', 'catatan').value;
            expect(catatan).toBe('Ingin hamil lagi, mencoba 6 sampai 12 bulan, pernah periksa promil');
            expect(catatan).not.toMatch(/[()]/);
            const withApa = buildProposal({
                ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', complaints: ['ingin_hamil_lagi'],
                answers: { lama_mencoba: '6_12_bulan', periksa_promil: 'ya', periksa_promil_apa: 'HSG' }
            });
            expect(field(withApa, 'keluhan', 'catatan').value).toBe('Ingin hamil lagi, mencoba 6 sampai 12 bulan, pernah periksa promil (HSG)');
            const noneApa = buildProposal({
                ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', complaints: ['ingin_hamil_lagi'],
                answers: { periksa_promil: 'tidak', periksa_promil_apa: '-' }
            });
            expect(field(noneApa, 'keluhan', 'catatan').value).toBe('Ingin hamil lagi, belum pernah periksa promil');
        });

        test('a first clause without its answer keeps the complaint name', () => {
            const p = buildProposal({ ...base, complaints: ['perdarahan'], answers: { jumlah: 'sedikit' } });
            expect(field(p, 'keluhan', 'riwayat_kehamilan_saat_ini').value).toBe('Perdarahan, jumlah sedikit');
        });

        test('gyn_repro promil answers land in catatan, not keluhan_utama', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', complaints: ['belum_pernah_hamil'],
                answers: { lama_menikah: '1_2_tahun', lama_mencoba: '1_2_tahun', periksa_promil: 'tidak', periksa_promil_apa: '-', pasangan_diperiksa: 'belum' }
            });
            const catatan = field(p, 'keluhan', 'catatan');
            expect(catatan.value).toContain('Menikah 1 sampai 2 tahun');
            expect(catatan.value).toContain('pasangan diperiksa belum');
            const utama = field(p, 'keluhan', 'keluhan_utama');
            expect(utama.value).toBe('Ingin hamil, belum pernah hamil');
            expect(utama.value).not.toContain('Menikah');
        });

        test('gyn sentence goes to keluhan_utama', () => {
            const p = buildProposal({
                ...base, visitCategory: 'gyn_special', bookingCategory: 'gyn_special', complaints: ['keputihan', 'lainnya'],
                answers: { sejak: '4_7_hari', warna_keputihan: 'kuning', gatal_bau: ['gatal', 'bau'], lainnya_detail: 'Nyeri saat berhubungan' }
            });
            expect(field(p, 'keluhan', 'keluhan_utama').value)
                .toBe('Keputihan sejak 4 sampai 7 hari, warna kuning, gatal, berbau. Nyeri saat berhubungan');
        });

        test('Review Focus 2: booking obstetri but visit gyn_special puts obstetri-only text in extra_text', () => {
            const run = () => buildProposal({
                visitCategory: 'gyn_special', bookingCategory: 'obstetri', complaints: ['mual_muntah'],
                answers: { sejak: '4_7_hari', frekuensi_muntah: '1_3_kali', durasi_haid: 5, siklus_teratur: 'ya' },
                known: {}, story: 'cerita'
            });
            expect(run).not.toThrow();
            const p = run();
            expect(p.extra_text.join('\n')).toContain('Mual muntah sejak 4 sampai 7 hari, muntah 1 sampai 3 kali');
            expect(allFields(p).some(f => f.erm_key === 'riwayat_kehamilan_saat_ini')).toBe(false);
            expect(field(p, 'keluhan', 'keluhan_utama').value).toBe('Mual / muntah sejak 4 sampai 7 hari');
            // siklus_teratur has no gyn field: stays visible as text
            expect(p.extra_text.join('\n')).toContain('Apakah haid Anda teratur?');
            expect(p.story).toBe('cerita');
        });

        test('booking gyn_repro, visit obstetri: catatan text goes to extra_text', () => {
            const p = buildProposal({
                visitCategory: 'obstetri', bookingCategory: 'gyn_repro', complaints: ['ingin_hamil_lagi'],
                answers: { lama_mencoba: '1_2_tahun' }, known: { is_returning: true }, story: ''
            });
            expect(p.extra_text.join('\n')).toContain('Ingin hamil lagi, mencoba 1 sampai 2 tahun');
            expect(allFields(p).some(f => f.erm_key === 'catatan')).toBe(false);
        });

        test('Review Focus 3: stale keys and option values are ignored', () => {
            const p = buildProposal({
                ...base, complaints: ['perdarahan', 'bukan_ada'],
                answers: { old_removed_key: 'x', jumlah: 'dewa', sejak: 'dulu', kb: 'susuk_lama', alergi_obat: 'Penisilin' }
            });
            const flat = JSON.stringify(p);
            expect(flat).not.toContain('old_removed_key');
            expect(flat).not.toContain('dewa');
            expect(flat).not.toContain('susuk_lama');
            expect(p.danger).toEqual([]);
            expect(field(p, 'kb_alergi', 'alergi_obat').value).toBe('Penisilin');
            expect(field(p, 'kb_alergi', 'metode_kb_terakhir')).toBeFalsy();
        });

        test('never proposes record_datetime, usia_kehamilan or hpl', () => {
            const p = buildProposal({ ...base, answers: { hpht: '2026-09-02' }, known: { ongoing_hpht: '2026-07-01' } });
            const keys = allFields(p).map(f => f.erm_key);
            ['record_datetime', 'usia_kehamilan', 'hpl'].forEach(k => expect(keys).not.toContain(k));
        });

        test('history from kehamilan_sebelumnya uses the pregnancy card vocabulary', () => {
            const p = buildProposal({
                ...base,
                answers: {
                    gravida: 4,
                    kehamilan_sebelumnya: [
                        { outcome: 'lahir_hidup', year: 2018, term: 'aterm', delivery_method: 'normal', babies: [{ weight_g: 3100, sex: 'L' }] },
                        { outcome: 'lahir_hidup', year: 2020, term: 'preterm', delivery_method: 'sesar', babies: [{ weight_g: 2400, sex: 'P' }, { weight_g: 2300, sex: 'L' }] },
                        { outcome: 'abortus', year: 2022, kuretase: 'ya' }
                    ]
                }
            });
            expect(p.history).toHaveLength(3);
            expect(p.history[0]).toMatchObject({
                outcome: 'lahir_hidup', year: 2018, term: 'aterm', delivery_method: 'Spt B (Spontan)',
                babies: [{ alive: true, weight_g: 3100, sex: 'L' }]
            });
            expect(p.history[1].delivery_method).toBe('SC (Caesar)');
            expect(p.history[1].babies).toHaveLength(2);
            expect(p.history[2]).toMatchObject({ outcome: 'abortus', year: 2022, kuretase: 'Ya', babies: [] });
            p.history.forEach(h => expect(typeof h.display).toBe('string'));
            expect(allFields(p).some(f => f.erm_key === 'kehamilan_sebelumnya')).toBe(false);
        });

        test('empty proposal for a patient who answered nothing', () => {
            const p = buildProposal({ ...base, known: { is_returning: true } });
            expect(p).toEqual({ groups: [], history: [], hpht_forgotten: false, extra_text: [], story: '', danger: [] });
        });

        test('group codes are the contract', () => {
            const p = buildProposal({
                ...base, complaints: ['kontrol_rutin'],
                answers: { hpht: '2026-09-02', gravida: 1, kb: 'pil', penyakit: ['asma'] },
                known: { values: { alergi_obat: '-' }, origins: { alergi_obat: 'formulir identitas' } }
            });
            expect(p.groups.map(g => g.code)).toEqual(['keluhan', 'haid', 'riwayat', 'kb_alergi', 'penyakit', 'data_lama']);
            p.groups.forEach(g => expect(typeof g.label).toBe('string'));
        });

        test('R7: kehamilan_sebelumnya on gyn when gravida >= 1, obstetri when gravida > 1; history kept for gyn', () => {
            ['gyn_repro', 'gyn_special'].forEach(category => {
                const base = { category, complaints: [], known: {} };
                expect(keysOf(buildQuestions({ ...base, answers: { gravida: 0 } }))).not.toContain('kehamilan_sebelumnya');
                expect(keysOf(buildQuestions({ ...base, answers: { gravida: 1 } }))).toContain('kehamilan_sebelumnya');
                expect(keysOf(buildQuestions({ ...base, answers: {} }))).not.toContain('kehamilan_sebelumnya');
            });
            const ob = { category: 'obstetri', complaints: [], known: {} };
            expect(keysOf(buildQuestions({ ...ob, answers: { gravida: 1 } }))).not.toContain('kehamilan_sebelumnya');
            expect(keysOf(buildQuestions({ ...ob, answers: { gravida: 2 } }))).toContain('kehamilan_sebelumnya');
            const p = buildProposal({
                visitCategory: 'gyn_special', bookingCategory: 'gyn_special', complaints: [], known: {},
                answers: { gravida: 1, kehamilan_sebelumnya: [{ outcome: 'abortus', year: 2021, kuretase: 'tidak' }] }, story: ''
            });
            expect(p.history).toHaveLength(1);
            expect(allFields(p).some(f => f.erm_key === 'kehamilan_sebelumnya')).toBe(false);
        });

        test('R7/R9: gyn_repro gravida 1 history is in the proposal even when pregnancy rows exist', () => {
            const answers = { gravida: 1, kehamilan_sebelumnya: [{ outcome: 'abortus', year: 2020 }] };
            const p = buildProposal({
                visitCategory: 'gyn_repro', bookingCategory: 'gyn_repro', complaints: [], answers,
                known: { has_pregnancy_rows: true }, story: ''
            });
            expect(p.history).toHaveLength(1);
        });

        test('ongoing pregnancy hpht wins over an old anamnesa hpht (obstetri)', () => {
            const p = buildProposal({
                ...base, known: { is_returning: true, ongoing_hpht: '2026-07-01', values: { hpht: '2025-01-01', alergi_obat: '-' }, origins: { hpht: 'anamnesa 2025-02-01' } }
            });
            const hphts = allFields(p).filter(f => f.erm_key === 'hpht');
            expect(hphts).toHaveLength(1);
            expect(hphts[0]).toMatchObject({ value: '2026-07-01', source: 'previous', origin: 'data kehamilan' });
        });

        test('sejak is attached to its own complaint', () => {
            const both = buildProposal({
                ...base, complaints: ['perdarahan', 'gerakan_janin'], answers: { sejak: '1_3_hari', sejak_gerak: 'hari_ini' }
            });
            expect(field(both, 'keluhan', 'keluhan_utama').value)
                .toBe('Perdarahan / flek sejak 1 sampai 3 hari, Gerakan janin terasa berkurang sejak mulai hari ini');
            const alone = buildProposal({ ...base, complaints: ['gerakan_janin'], answers: { sejak_gerak: '4_7_hari' } });
            expect(field(alone, 'keluhan', 'keluhan_utama').value).toBe('Gerakan janin terasa berkurang sejak 4 sampai 7 hari');
            const noSejak = buildProposal({ ...base, complaints: ['perdarahan', 'kontrol_rutin'], answers: { sejak: '1_3_hari' } });
            expect(field(noSejak, 'keluhan', 'keluhan_utama').value).toContain('Perdarahan / flek sejak 1 sampai 3 hari');
            expect(field(noSejak, 'keluhan', 'keluhan_utama').value).not.toMatch(/Kontrol rutin, tidak ada keluhan sejak/);
        });

        test('R9: the proposal does not depend on known gating', () => {
            const answers = {
                gravida: 3, para: 1, abortus: 1, anak_hidup: 1, hpht: '2026-09-02', kb: 'pil', alergi_obat: 'Penisilin',
                kehamilan_sebelumnya: [{ outcome: 'lahir_hidup', year: 2019, term: 'aterm', delivery_method: 'normal' }]
            };
            const run = known => buildProposal({ ...base, complaints: ['kontrol_rutin'], answers, known });
            const strip = p => JSON.stringify({ groups: p.groups.filter(g => g.code !== 'data_lama'), history: p.history });
            const plain = strip(run({}));
            expect(strip(run({ has_pregnancy_rows: true }))).toBe(plain);
            expect(strip(run({ is_returning: true }))).toBe(plain);
            expect(strip(run({ ongoing_hpht: '2026-07-01', values: { kb: 'iud', gravida: 5 } }))).toBe(plain);
            expect(field(run({ has_pregnancy_rows: true }), 'riwayat', 'gravida')).toMatchObject({ value: '3' });
        });
    });
});

describe('complaint pasca_salin (control after delivery)', () => {
    const r = require('../../services/PreAnamnesaRules');
    const questionKeys = (complaints, known, answers = {}) =>
        r.buildQuestions({ category: 'obstetri', complaints, known, answers }).questions.map(x => x.key);
    const returning = { is_returning: true, has_pregnancy_rows: true, values: {}, origins: {} };
    const hphtFields = proposal => proposal.groups.flatMap(g => g.fields).filter(f => f.erm_key === 'hpht');
    const propose = (complaints, answers, known, visitCategory = 'obstetri') =>
        r.buildProposal({ visitCategory, bookingCategory: 'obstetri', complaints, answers, story: '', known });

    test('the HPHT question is not asked, alone or with other complaints', () => {
        expect(questionKeys(['pasca_salin'], returning)).toEqual(['keluhan_pasca_salin']);
        expect(questionKeys(['kontrol_rutin', 'pasca_salin'], returning)).not.toContain('hpht');
        const input = { category: 'obstetri', complaints: ['pasca_salin'], answers: { keluhan_pasca_salin: '-' }, story: '', known: returning };
        expect(r.missing(input)).toEqual([]);
        expect(r.progress(input)).toEqual({ done: 2, total: 2 });
    });

    test('a new patient keeps every other baseline question', () => {
        const known = { is_returning: false, has_pregnancy_rows: false, values: {}, origins: {} };
        const without = questionKeys(['kontrol_rutin'], known);
        expect(without).toContain('hpht');
        expect(questionKeys(['pasca_salin'], known)).toEqual(['keluhan_pasca_salin', ...without.filter(k => k !== 'hpht')]);
    });

    test('pasca_salin absent: HPHT still asked', () => {
        expect(questionKeys(['kontrol_rutin'], returning)).toEqual(['hpht']);
    });

    test('the proposal has no HPHT, from the pregnancy, an old value or a stored answer', () => {
        const known = { ...returning, ongoing_hpht: '2026-03-17', values: { hpht: '2026-03-17' } };
        const proposal = propose(['kontrol_rutin', 'pasca_salin'], { hpht: '2026-03-20', keluhan_pasca_salin: 'Nyeri luka' }, known);
        expect(proposal.pasca_salin).toBe(true);
        expect(hphtFields(proposal)).toEqual([]);
        expect(JSON.stringify(proposal)).not.toMatch(/2026|03\/2026/);
        expect(proposal.groups[0].fields.map(f => f.value)).toContain('Kontrol rutin, tidak ada keluhan. Kontrol setelah melahirkan, keluhan: Nyeri luka');
        expect(propose(['pasca_salin'], { hpht: 'lupa' }, known).hpht_forgotten).toBe(false);
        expect(hphtFields(propose(['pasca_salin'], { hpht: '2026-03-20' }, known, 'gyn_special'))).toEqual([]);
    });

    test('"Tidak ada" leaves only the complaint name', () => {
        const proposal = propose(['pasca_salin'], { keluhan_pasca_salin: '-' }, returning);
        expect(proposal.groups[0].fields.find(f => f.erm_key === 'riwayat_kehamilan_saat_ini').value).toBe('Kontrol setelah melahirkan');
    });

    test('taking the complaint away brings HPHT and its stored answer back, without the flag', () => {
        const proposal = propose(['kontrol_rutin'], { hpht: '2026-03-20', keluhan_pasca_salin: 'Nyeri luka' }, returning);
        expect(hphtFields(proposal)).toHaveLength(1);
        expect(proposal).not.toHaveProperty('pasca_salin');
        expect(JSON.stringify(proposal)).not.toContain('Nyeri luka');
    });
});
