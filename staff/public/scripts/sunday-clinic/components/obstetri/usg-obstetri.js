/**
 * USG Component for Obstetri Patients - 4 Trimester Format
 * Classic format with 4 tabs: Trimester 1, 2, Screening, and 3
 */

import { imageAttributes, linkAttributes } from '../../../protected-media.js';

// Checklist of the congenital screening: one for a single fetus, one per fetus for twins.
const SCREENING_GROUPS = [
    ['Kepala dan Otak:', [
        ['hemisphere', 'Simetris hemisfer, Falx cerebri jelas'],
        ['lateral_vent', 'Ventrikel lateral, Atrium < 10 mm'],
        ['cavum', 'Cavum septum pellucidum']
    ]],
    ['Muka dan Leher:', [
        ['profile', 'Profil muka normal'],
        ['nasal_bone', 'Tulang hidung tampak, ukuran normal'],
        ['upper_lip', 'Garis bibir atas menyambung']
    ]],
    ['Jantung dan Rongga Dada:', [
        ['4chamber', 'Gambaran jelas 4-chamber view'],
        ['heart_left', 'Jantung di sebelah kiri'],
        ['apex', 'Apex jantung kearah kiri (~45°)'],
        ['heart_size', 'Besar jantung <1/3 area dada']
    ]],
    ['Tulang Belakang:', [
        ['vertebra', 'Tidak tampak kelainan vertebra'],
        ['skin', 'Garis kulit tampak baik']
    ]],
    ['Anggota Gerak:', [
        ['upper_limbs', 'Alat gerak kiri kanan atas normal'],
        ['lower_limbs', 'Alat gerak kiri kanan bawah normal']
    ]],
    ['Rongga Perut:', [
        ['stomach', 'Lambung di sebelah kiri'],
        ['liver', 'Posisi liver dan echogenocity normal'],
        ['kidneys', 'Terlihat ginjal kiri & kanan'],
        ['bladder', 'Kandung kemih terisi'],
        ['cord', 'Insersi tali pusat baik'],
        ['abdominal_wall', 'Dinding perut tidak tampak defek']
    ]]
];
const SCREENING_FIELDS = [...SCREENING_GROUPS.flatMap(([, items]) => items.map(([name]) => name)), 'no_anomaly', 'suspect'];

// Trimester 1 dating from sizes in cm. CRL: Hadlock 1992 (CRL in cm, result in weeks).
// GS: mean sac diameter in mm + 30 days. CRL wins over GS. HPL is never touched here.
const CRL_RANGE_CM = [0.2, 8.4];
const GS_RANGE_CM = [0.2, 3.3];
const sizeOf = (value) => {
    const size = parseFloat(String(value ?? '').replace(',', '.'));
    return Number.isFinite(size) && size > 0 ? size : null;
};
const ageText = (days) => `${Math.floor(days / 7)} minggu ${days % 7} hari`;
const AGE_SOURCE = { crl: 'CRL', gs: 'GS' };

/** -> { days, source, text } | { outOfRange: true, source } | null (nothing to compute from). */
function firstTrimesterAge(gsCm, crlCm) {
    const crl = sizeOf(crlCm);
    const gs = sizeOf(gsCm);
    const source = crl !== null ? 'crl' : (gs !== null ? 'gs' : null);
    if (!source) return null;
    const [size, range] = source === 'crl' ? [crl, CRL_RANGE_CM] : [gs, GS_RANGE_CM];
    if (size < range[0] || size > range[1]) return { outOfRange: true, source };
    const days = source === 'crl'
        ? Math.round(7 * Math.exp(1.684969 + 0.315646 * crl - 0.049306 * crl ** 2 + 0.004057 * crl ** 3 - 0.000120456 * crl ** 4))
        : Math.round(gs * 10) + 30;
    return { days, source, text: ageText(days) };
}

/** The GS, CRL and age inputs of one embryo (`prefix` = t1, t1_a or t1_b). */
function sizeDatingInputs(prefix, data) {
    const attr = (value) => String(value || '').replace(/"/g, '&quot;');
    const update = `oninput="window.updateFirstTrimesterAge && window.updateFirstTrimesterAge('${prefix}')"`;
    const days = parseInt(data.ga_days, 10);
    const saved = Number.isFinite(days)
        ? `${ageText(days)}${AGE_SOURCE[data.ga_source] ? ` (dari ${AGE_SOURCE[data.ga_source]})` : ''}`
        : (data.ga_weeks ? `${data.ga_weeks} minggu` : '');
    // Records from before the sizes hold the GS in weeks; it is kept, not shown as a size.
    const oldGs = data.gs && !data.gs_cm ? `<small class="text-muted">Data lama: ${attr(data.gs)} minggu</small>` : '';
    return {
        gs: `<div class="input-group">
                <input type="number" step="0.01" min="0" class="form-control usg-field" name="${prefix}_gs_cm" value="${attr(data.gs_cm)}" placeholder="0.0" ${update}>
                <div class="input-group-append"><span class="input-group-text">cm</span></div>
            </div>
            <input type="hidden" name="${prefix}_gs" value="${attr(data.gs)}">${oldGs}`,
        crl: `<div class="input-group">
                <input type="number" step="0.01" min="0" class="form-control usg-field" name="${prefix}_crl" value="${attr(data.crl)}" placeholder="0.0" ${update}>
                <div class="input-group-append"><span class="input-group-text">cm</span></div>
            </div>`,
        age: `<input type="text" class="form-control" name="${prefix}_ga_text" value="${attr(saved)}" readonly style="background-color: #f8f9fa;" placeholder="Otomatis dari CRL / GS">
            <input type="hidden" name="${prefix}_ga_days" value="${attr(data.ga_days)}">
            <input type="hidden" name="${prefix}_ga_source" value="${attr(data.ga_source)}">
            <input type="hidden" name="${prefix}_ga_weeks" value="${attr(data.ga_weeks)}">`
    };
}

export default {
    firstTrimesterAge,
    /**
     * Render USG form for Obstetri with 4 trimester tabs
     */
    async render(state) {
        // Load saved USG data from medical records using getMedicalRecordContext
        const { getMedicalRecordContext } = await import('../../utils/helpers.js');

        // Debug: Check state structure
        console.log('[USG Obstetri] Render - state.medicalRecords:', state.medicalRecords);
        console.log('[USG Obstetri] Render - state.medicalRecords?.byType?.usg:', state.medicalRecords?.byType?.usg);

        const context = getMedicalRecordContext(state, 'usg');
        const savedData = context?.data || {};

        // Debug: Log what data is being loaded
        console.log('[USG Obstetri] Render - context:', context);
        console.log('[USG Obstetri] Render - savedData:', savedData);
        console.log('[USG Obstetri] Render - photos:', savedData.photos);
        console.log('[USG Obstetri] Render - photos count:', savedData.photos?.length || 0);

        // Use saved data if available
        const data = savedData;

        // Get saved datetime or default to current time
        const now = new Date();
        const defaultDatetime = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const recordDatetime = data.record_datetime || defaultDatetime;

        const escapeHtml = (str) => {
            if (!str) return '';
            return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        };

        // Determine current trimester from saved data (default to first)
        const currentTrimester = data.current_trimester || data.trimester || 'first';

        // Define switchTrimester function globally
        if (!window.switchTrimester) {
            window.switchTrimester = function(evt, trimester) {
                document.querySelectorAll('.trimester-content').forEach(el => el.style.display = 'none');
                document.getElementById('usg-trimester-' + trimester).style.display = 'block';
                document.querySelectorAll('.trimester-selector .btn').forEach(btn => btn.classList.remove('active'));
                evt.target.closest('.btn').classList.add('active');
            };
        }

        // Define calculateFromEDD function globally
        // Calculates LMP (HPHT) = HPL - 280 days and Gestational Age from LMP to today
        if (!window.calculateFromEDD) {
            window.calculateFromEDD = function(prefix) {
                const eddInput = document.getElementById(`${prefix}-edd-input`);
                const lmpInput = document.getElementById(`${prefix}-lmp-calculated`);
                const gaInput = document.getElementById(`${prefix}-ga-calculated`);

                if (!eddInput || !eddInput.value) {
                    if (lmpInput) lmpInput.value = '';
                    if (gaInput) gaInput.value = '';
                    return;
                }

                // Calculate LMP = EDD - 280 days
                // Parse as local date (not UTC) to avoid timezone issues
                const [year, month, day] = eddInput.value.split('-').map(Number);
                const edd = new Date(year, month - 1, day);  // Local midnight
                const lmp = new Date(edd);
                lmp.setDate(lmp.getDate() - 280);

                // Format LMP for date input (YYYY-MM-DD) using local date
                const lmpFormatted = `${lmp.getFullYear()}-${String(lmp.getMonth() + 1).padStart(2, '0')}-${String(lmp.getDate()).padStart(2, '0')}`;
                if (lmpInput) lmpInput.value = lmpFormatted;

                // Calculate gestational age from LMP to today
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const diffMs = today - lmp;
                const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

                if (diffDays >= 0) {
                    const weeks = Math.floor(diffDays / 7);
                    const days = diffDays % 7;
                    if (gaInput) gaInput.value = `${weeks} minggu ${days} hari`;
                } else {
                    if (gaInput) gaInput.value = 'Tanggal tidak valid';
                }
            };
        }

        // GS / CRL typed (or applied from a photo): work out the gestational age of that embryo.
        window.updateFirstTrimesterAge = function(prefix) {
            const field = (name) => document.querySelector(`[name="${prefix}_${name}"]`);
            if (!field('ga_text')) return;
            const result = firstTrimesterAge(field('gs_cm')?.value, field('crl')?.value);
            const ok = result && !result.outOfRange;
            field('ga_text').value = ok ? `${result.text} (dari ${AGE_SOURCE[result.source]})` : (result ? 'Di luar rentang rumus' : '');
            field('ga_days').value = ok ? result.days : '';
            field('ga_source').value = ok ? result.source : '';
            field('ga_weeks').value = ok ? (result.days / 7).toFixed(1) : '';
        };

        window.toggleUSGMultipleFormat = function(prefix) {
            const countName = prefix === 't1' ? 't1_embryo_count' : `${prefix}_fetus_count`;
            const selected = document.querySelector(`input[name="${countName}"]:checked`)?.value;
            const isMultiple = selected === 'multiple';

            document.querySelectorAll(`.${prefix}-single-format`).forEach(el => {
                el.style.display = isMultiple ? 'none' : '';
            });

            document.querySelectorAll(`.${prefix}-multiple-format`).forEach(el => {
                el.style.display = isMultiple ? '' : 'none';
            });
        };

        // The AFI number is only asked when "AFI" is the chosen answer.
        window.toggleUSGFluid = function(prefix) {
            const group = document.querySelector(`.${prefix}-afi-value`);
            const choice = document.querySelector(`input[name="${prefix}_amniotic_fluid"]:checked`)?.value;
            if (group) group.style.display = choice === 'afi' ? '' : 'none';
        };

        // "Pilih semua" ticks the findings of its own checklist, never the conclusion.
        window.toggleScreeningAll = function(box) {
            box.closest('.scr-checklist').querySelectorAll('.scr-item').forEach(item => { item.checked = box.checked; });
        };
        window.syncScreeningAll = function(item) {
            const list = item.closest('.scr-checklist');
            list.querySelector('.scr-select-all').checked = !list.querySelector('.scr-item:not(:checked)');
        };

        setTimeout(() => {
            ['t1', 't2', 'scr', 't3'].forEach(prefix => window.toggleUSGMultipleFormat(prefix));
        }, 0);

        return `
            <div class="sc-section">
                <div class="sc-section-header">
                    <h3>USG Obstetri</h3>
                    <button type="button" class="btn btn-outline-info btn-sm ml-auto" id="btn-read-usg-photo" onclick="window.showUSGReaderModal()">
                        <i class="fas fa-magic mr-1"></i>Baca dari Foto
                    </button>
                </div>
                <div class="form-group mb-3 sc-form-limit-md">
                    <label class="font-weight-bold text-primary">
                        <i class="fas fa-clock mr-1"></i>Tanggal & Jam Pemeriksaan <span class="text-danger">*</span>
                    </label>
                    <input type="datetime-local"
                           class="form-control"
                           id="usg-datetime"
                           value="${escapeHtml(recordDatetime)}"
                           autocomplete="off"
                           required>
                </div>
                <div class="sc-card">
                    <!-- Trimester Selector -->
                    <div class="trimester-selector mb-4">
                        <div class="btn-group btn-group-toggle" data-toggle="buttons" role="group">
                            <label class="btn btn-outline-primary ${currentTrimester === 'first' ? 'active' : ''}" onclick="window.switchTrimester(event, 'first')">
                                <input type="radio" name="trimester" value="first" ${currentTrimester === 'first' ? 'checked' : ''}> Trimester 1 (1-13w)
                            </label>
                            <label class="btn btn-outline-primary ${currentTrimester === 'second' ? 'active' : ''}" onclick="window.switchTrimester(event, 'second')">
                                <input type="radio" name="trimester" value="second" ${currentTrimester === 'second' ? 'checked' : ''}> Trimester 2 (14-27w)
                            </label>
                            <label class="btn btn-outline-primary ${currentTrimester === 'screening' ? 'active' : ''}" onclick="window.switchTrimester(event, 'screening')">
                                <input type="radio" name="trimester" value="screening" ${currentTrimester === 'screening' ? 'checked' : ''}> Skrining Kongenital (18-23w)
                            </label>
                            <label class="btn btn-outline-primary ${currentTrimester === 'third' ? 'active' : ''}" onclick="window.switchTrimester(event, 'third')">
                                <input type="radio" name="trimester" value="third" ${currentTrimester === 'third' ? 'checked' : ''}> Trimester 3 (28+w)
                            </label>
                        </div>
                    </div>

                    <!-- Trimester 1 Content -->
                    <div id="usg-trimester-first" class="trimester-content" style="display: ${currentTrimester === 'first' ? 'block' : 'none'};">
                        ${this.renderTrimester1(data)}
                    </div>

                    <!-- Trimester 2 Content -->
                    <div id="usg-trimester-second" class="trimester-content" style="display: ${currentTrimester === 'second' ? 'block' : 'none'};">
                        ${this.renderTrimester2(data)}
                    </div>

                    <!-- Screening Content -->
                    <div id="usg-trimester-screening" class="trimester-content" style="display: ${currentTrimester === 'screening' ? 'block' : 'none'};">
                        ${this.renderScreening(data)}
                    </div>

                    <!-- Trimester 3 Content -->
                    <div id="usg-trimester-third" class="trimester-content" style="display: ${currentTrimester === 'third' ? 'block' : 'none'};">
                        ${this.renderTrimester3(data)}
                    </div>

                    <!-- USG Photos Section -->
                    <div class="border-top pt-4 mt-4">
                        <h5 class="text-info font-weight-bold"><i class="fas fa-camera"></i> FOTO USG</h5>
                        <div class="form-group">
                            <div class="custom-file mb-3">
                                <input type="file" class="custom-file-input" id="usg-photo-upload" accept="image/*" multiple>
                                <label class="custom-file-label" for="usg-photo-upload">Pilih foto USG...</label>
                            </div>
                            <small class="form-text text-muted">Format: JPG, PNG. Maksimal 10MB per file.</small>
                        </div>
                        <div id="usg-photos-grid" class="row mb-3">
                            ${this.renderPhotosGrid(data.photos || [])}
                        </div>
                        <input type="hidden" id="usg-photos-data" value="${JSON.stringify(data.photos || []).replace(/"/g, '&quot;')}">
                    </div>

                    <!-- Save Button -->
                    <div class="text-right mt-4">
                        <button type="button" class="btn btn-primary" id="btn-save-usg" onclick="window.saveUSGExam()">
                            <i class="fas fa-save mr-2"></i>Simpan USG
                        </button>
                    </div>
                </div>
            </div>

            <!-- Event handlers are set up in usg.js afterRender() -->
        `;
    },

    renderRadioGroup(prefix, field, label, options, value, onchange = '') {
        return `
                    <label class="font-weight-bold">${label}</label>
                    <div class="d-flex gap-2 flex-wrap">
                        ${options.map(([option, text]) => `
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_${field}" id="${prefix}-${field.replace(/_/g, '-')}-${option}" value="${option}"${value === option ? ' checked' : ''}${onchange ? ` onchange="${onchange}"` : ''}>
                            <label class="custom-control-label" for="${prefix}-${field.replace(/_/g, '-')}-${option}">${text}</label>
                        </div>`).join('')}
                    </div>`;
    },

    renderTwinTypeFields(prefix, data) {
        return `
            <div class="form-row ${prefix}-multiple-format" style="display:none;">
                <div class="form-group col-md-6">${this.renderRadioGroup(prefix, 'chorionicity', 'Plasenta', [['dichorion', 'Dichorion'], ['monochorion', 'Monochorion']], data.chorionicity)}
                </div>
                <div class="form-group col-md-6">${this.renderRadioGroup(prefix, 'amnionicity', 'Ketuban', [['diamnion', 'Diamnion'], ['monoamnion', 'Monoamnion']], data.amnionicity)}
                </div>
            </div>`;
    },

    renderFluidField(prefix, data) {
        // Records saved before this choice existed only have the AFI number.
        const choice = data.amniotic_fluid || (data.afi ? 'afi' : '');
        return `
                <div class="form-group col-md-4">${this.renderRadioGroup(prefix, 'amniotic_fluid', 'Jumlah Ketuban',
                    [['adequate', 'Cukup'], ['low', 'Kurang'], ['afi', 'AFI']], choice, `window.toggleUSGFluid('${prefix}')`)}
                    <div class="input-group mt-2 ${prefix}-afi-value"${choice === 'afi' ? '' : ' style="display:none;"'}>
                        <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_afi" aria-label="AFI" value="${String(data.afi || '').replace(/"/g, '&quot;')}">
                        <div class="input-group-append"><span class="input-group-text">cm (5-25)</span></div>
                    </div>
                </div>`;
    },

    renderTwinFirstTrimesterFields(prefix, data) {
        const escapeHtml = (str) => str ? String(str).replace(/"/g, '&quot;') : '';
        const embryos = data.embryos || {};
        const renderEmbryo = (key, label) => {
            const embryo = embryos[key] || {};
            const inputs = sizeDatingInputs(`${prefix}_${key}`, embryo);
            return `
                <div class="col-md-6 mb-3">
                    <div class="border rounded p-3 h-100 bg-light">
                        <h6 class="font-weight-bold text-primary mb-3">${label}</h6>
                        <div class="form-row">
                            <div class="form-group col-md-6">
                                <label>Kantung Kehamilan (GS)</label>
                                ${inputs.gs}
                            </div>
                            <div class="form-group col-md-6">
                                <label>CRL</label>
                                ${inputs.crl}
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group col-md-6">
                                <label>Usia Kehamilan</label>
                                ${inputs.age}
                            </div>
                            <div class="form-group col-md-6">
                                <label>Detak Jantung</label>
                                <div class="input-group">
                                    <input type="number" class="form-control usg-field" name="${prefix}_${key}_heart_rate" value="${escapeHtml(embryo.heart_rate || '')}" placeholder="0">
                                    <div class="input-group-append"><span class="input-group-text">x/menit</span></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        };

        return `
            <div class="${prefix}-multiple-format" style="display:none;">
                <h5 class="mt-3 mb-2">Biometri Kehamilan Kembar</h5>
                <div class="form-row">
                    ${renderEmbryo('a', 'Embrio A')}
                    ${renderEmbryo('b', 'Embrio B')}
                </div>
            </div>
        `;
    },

    renderTwinFetusFields(prefix, data) {
        const escapeHtml = (str) => str ? String(str).replace(/"/g, '&quot;') : '';
        const fetuses = data.fetuses || {};
        const renderFetus = (key, label) => {
            const fetus = fetuses[key] || {};
            return `
                <div class="col-md-6 mb-3">
                    <div class="border rounded p-3 h-100 bg-light">
                        <h6 class="font-weight-bold text-primary mb-3">${label}</h6>
                        <div class="form-row">
                            <div class="form-group col-md-6">
                                <label>Jenis Kelamin</label>
                                <select class="form-control usg-field" name="${prefix}_${key}_gender">
                                    <option value="" ${!fetus.gender ? 'selected' : ''}>Belum dinilai</option>
                                    <option value="male" ${fetus.gender === 'male' ? 'selected' : ''}>Laki-laki</option>
                                    <option value="female" ${fetus.gender === 'female' ? 'selected' : ''}>Perempuan</option>
                                    <option value="not_visible" ${fetus.gender === 'not_visible' ? 'selected' : ''}>Tidak tampak</option>
                                </select>
                            </div>
                            <div class="form-group col-md-6">
                                <label>Presentasi</label>
                                <select class="form-control usg-field" name="${prefix}_${key}_presentation">
                                    <option value="" ${!fetus.presentation ? 'selected' : ''}>Belum dinilai</option>
                                    <option value="cephalic" ${fetus.presentation === 'cephalic' ? 'selected' : ''}>Kepala</option>
                                    <option value="breech" ${fetus.presentation === 'breech' ? 'selected' : ''}>Bokong</option>
                                    <option value="shoulder" ${fetus.presentation === 'shoulder' ? 'selected' : ''}>Bahu/Punggung</option>
                                </select>
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group col-md-3">
                                <label>BPD</label>
                                <div class="input-group">
                                    <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_${key}_bpd" value="${escapeHtml(fetus.bpd || '')}">
                                    <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                                </div>
                            </div>
                            <div class="form-group col-md-3">
                                <label>AC</label>
                                <div class="input-group">
                                    <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_${key}_ac" value="${escapeHtml(fetus.ac || '')}">
                                    <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                                </div>
                            </div>
                            <div class="form-group col-md-3">
                                <label>FL</label>
                                <div class="input-group">
                                    <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_${key}_fl" value="${escapeHtml(fetus.fl || '')}">
                                    <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                                </div>
                            </div>
                            <div class="form-group col-md-3">
                                <label>DJJ</label>
                                <div class="input-group">
                                    <input type="number" class="form-control usg-field" name="${prefix}_${key}_heart_rate" value="${escapeHtml(fetus.heart_rate || '')}">
                                    <div class="input-group-append"><span class="input-group-text">x/m</span></div>
                                </div>
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group col-md-6">
                                <label>EFW</label>
                                <div class="input-group">
                                    <input type="text" class="form-control usg-field" name="${prefix}_${key}_efw" value="${escapeHtml(fetus.efw || '')}">
                                    <div class="input-group-append"><span class="input-group-text">gram</span></div>
                                </div>
                            </div>
                            <div class="form-group col-md-6">
                                <label>Catatan ${label}</label>
                                <input type="text" class="form-control usg-field" name="${prefix}_${key}_notes" value="${escapeHtml(fetus.notes || '')}" placeholder="Letak/plasenta/catatan khusus">
                            </div>
                        </div>
                    </div>
                </div>
            `;
        };

        return `
            <div class="${prefix}-multiple-format" style="display:none;">
                <h5 class="mt-3 mb-2">Biometri Kehamilan Kembar</h5>
                <div class="form-row">
                    ${renderFetus('a', 'Janin A')}
                    ${renderFetus('b', 'Janin B')}
                </div>
            </div>
        `;
    },

    collectTwinFirstTrimesterData(prefix) {
        const collect = (key) => ({
            ...this.collectSizeDating(`${prefix}_${key}`),
            heart_rate: document.querySelector(`[name="${prefix}_${key}_heart_rate"]`)?.value || ''
        });
        return { a: collect('a'), b: collect('b') };
    },

    /** Sizes and computed age of one embryo; `gs` (weeks) only exists on older records. */
    collectSizeDating(prefix) {
        const read = (name) => document.querySelector(`[name="${prefix}_${name}"]`)?.value || '';
        return {
            gs: read('gs'),
            gs_cm: read('gs_cm'),
            crl: read('crl'),
            ga_days: read('ga_days'),
            ga_source: read('ga_source'),
            ga_weeks: read('ga_weeks')
        };
    },

    collectTwinFetusData(prefix) {
        const read = (name) => document.querySelector(`[name="${name}"]`)?.value || '';
        const collect = (key) => ({
            gender: read(`${prefix}_${key}_gender`),
            presentation: read(`${prefix}_${key}_presentation`),
            bpd: read(`${prefix}_${key}_bpd`),
            ac: read(`${prefix}_${key}_ac`),
            fl: read(`${prefix}_${key}_fl`),
            heart_rate: read(`${prefix}_${key}_heart_rate`),
            efw: read(`${prefix}_${key}_efw`),
            notes: read(`${prefix}_${key}_notes`)
        });

        return {
            a: collect('a'),
            b: collect('b')
        };
    },

    /**
     * Render Trimester 1 (1-13 weeks)
     */
    renderTrimester1(data) {
        const t1 = data.trimester_1 || {};
        const escapeHtml = (str) => str ? String(str).replace(/"/g, '&quot;') : '';
        const inputs = sizeDatingInputs('t1', t1);

        return `
            <h4 class="mb-3">TRIMESTER PERTAMA (1-13 minggu)</h4>
            <div class="form-row">
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Tanggal</label>
                    <input type="date" class="form-control usg-field" name="t1_date" value="${escapeHtml(t1.date || '')}">
                </div>
                <div class="form-group col-md-8">
                    <label class="font-weight-bold">Jumlah Embrio</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t1_embryo_count" id="t1-not-visible" value="not_visible" ${t1.embryo_count === 'not_visible' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('t1')">
                            <label class="custom-control-label" for="t1-not-visible">Belum Tampak</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t1_embryo_count" id="t1-single" value="single" ${(t1.embryo_count || 'single') === 'single' && t1.embryo_count !== 'not_visible' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('t1')">
                            <label class="custom-control-label" for="t1-single">Tunggal</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t1_embryo_count" id="t1-multiple" value="multiple" ${t1.embryo_count === 'multiple' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('t1')">
                            <label class="custom-control-label" for="t1-multiple">Multipel</label>
                        </div>
                    </div>
                </div>
            </div>

            <div class="form-row t1-single-format">
                <div class="form-group col-md-3">
                    <label>Kantung Kehamilan (GS)</label>
                    ${inputs.gs}
                </div>
                <div class="form-group col-md-3">
                    <label>Crown Rump Length (CRL)</label>
                    ${inputs.crl}
                </div>
                <div class="form-group col-md-3">
                    <label>Usia Kehamilan</label>
                    ${inputs.age}
                </div>
                <div class="form-group col-md-3">
                    <label>Detak Jantung</label>
                    <div class="input-group">
                        <input type="number" class="form-control usg-field" name="t1_heart_rate" value="${escapeHtml(t1.heart_rate || '')}" placeholder="0">
                        <div class="input-group-append"><span class="input-group-text">x/menit</span></div>
                    </div>
                </div>
            </div>

            ${this.renderTwinFirstTrimesterFields('t1', t1)}
            ${this.renderTwinTypeFields('t1', t1)}

            <div class="form-row">
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Implantasi</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t1_implantation" id="t1-intrauterine" value="intrauterine" ${(t1.implantation || 'intrauterine') === 'intrauterine' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t1-intrauterine">Intrauterine</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t1_implantation" id="t1-ectopic" value="ectopic" ${t1.implantation === 'ectopic' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t1-ectopic">Ectopic</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-4">
                    <label>Hari Perkiraan Lahir (HPL/EDD)</label>
                    <input type="date" class="form-control usg-field" name="t1_edd" id="t1-edd-input" value="${escapeHtml(t1.edd || '')}" onchange="window.calculateFromEDD && window.calculateFromEDD('t1')">
                </div>
            </div>

            <div class="form-row">
                <div class="form-group col-md-4">
                    <label>HPHT/LMP <small class="text-muted">(dari HPL)</small></label>
                    <input type="date" class="form-control usg-field" name="t1_lmp" id="t1-lmp-calculated" value="${escapeHtml(t1.lmp || '')}" readonly style="background-color: #f8f9fa;">
                </div>
                <div class="form-group col-md-4">
                    <label>Usia Kehamilan <small class="text-muted">(dari HPL)</small></label>
                    <input type="text" class="form-control" id="t1-ga-calculated" value="${escapeHtml(t1.ga_from_edd || '')}" readonly style="background-color: #f8f9fa;" placeholder="Otomatis dari HPL">
                </div>
                <div class="form-group col-md-4">
                    <label>Nuchal Translucency (NT)</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="t1_nt" value="${escapeHtml(t1.nt || '')}" placeholder="0.0">
                        <div class="input-group-append"><span class="input-group-text">mm</span></div>
                    </div>
                    <small class="text-muted">Normal: < 3.0 mm</small>
                </div>
            </div>

            <div class="form-group">
                <label>Catatan</label>
                <textarea class="form-control usg-field" name="t1_notes" rows="2" placeholder="Catatan tambahan...">${escapeHtml(t1.notes || '')}</textarea>
            </div>
        `;
    },

    /**
     * Render Trimester 2 (14-27 weeks)
     */
    renderTrimester2(data) {
        return `
            <h4 class="mb-3">BIOMETRI JANIN - Trimester Kedua (14-27 minggu)</h4>
            ${this.renderSecondTrimesterFields('t2', data.trimester_2 || {})}
        `;
    },

    /**
     * Measurements of the trimester 2 tab ("t2") and of the congenital screening tab ("scr").
     */
    renderSecondTrimesterFields(prefix, tab) {
        const escapeHtml = (str) => str ? String(str).replace(/"/g, '&quot;') : '';

        return `
            <div class="form-row">
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Tanggal</label>
                    <input type="date" class="form-control usg-field" name="${prefix}_date" value="${escapeHtml(tab.date || '')}">
                </div>
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Jumlah Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_fetus_count" id="${prefix}-single" value="single" ${(tab.fetus_count || 'single') === 'single' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('${prefix}')">
                            <label class="custom-control-label" for="${prefix}-single">Tunggal</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_fetus_count" id="${prefix}-multiple" value="multiple" ${tab.fetus_count === 'multiple' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('${prefix}')">
                            <label class="custom-control-label" for="${prefix}-multiple">Multipel</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-4 ${prefix}-single-format">
                    <label class="font-weight-bold">Jenis Kelamin</label>
                    <div class="d-flex flex-wrap gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_gender" id="${prefix}-male" value="male" ${tab.gender === 'male' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-male">Laki-laki</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_gender" id="${prefix}-female" value="female" ${tab.gender === 'female' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-female">Perempuan</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_gender" id="${prefix}-gender-not-visible" value="not_visible" ${tab.gender === 'not_visible' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-gender-not-visible">Tidak tampak</label>
                        </div>
                    </div>
                </div>
            </div>

            <div class="form-row ${prefix}-single-format">
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Letak Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_fetus_lie" id="${prefix}-longitudinal" value="longitudinal" ${tab.fetus_lie === 'longitudinal' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-longitudinal">Membujur</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_fetus_lie" id="${prefix}-transverse" value="transverse" ${tab.fetus_lie === 'transverse' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-transverse">Melintang</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_fetus_lie" id="${prefix}-oblique" value="oblique" ${tab.fetus_lie === 'oblique' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-oblique">Oblique</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Presentasi Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_presentation" id="${prefix}-cephalic" value="cephalic" ${tab.presentation === 'cephalic' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-cephalic">Kepala</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_presentation" id="${prefix}-breech" value="breech" ${tab.presentation === 'breech' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-breech">Bokong</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_presentation" id="${prefix}-shoulder" value="shoulder" ${tab.presentation === 'shoulder' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-shoulder">Bahu/Punggung</label>
                        </div>
                    </div>
                </div>
            </div>

            <h5 class="mt-3 mb-2 ${prefix}-single-format">Biometri</h5>
            <div class="form-row ${prefix}-single-format">
                <div class="form-group col-md-3">
                    <label>BPD (Diameter Parietal)</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_bpd" value="${escapeHtml(tab.bpd || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>AC (Lingkar Perut)</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_ac" value="${escapeHtml(tab.ac || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>FL (Panjang Femur)</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="${prefix}_fl" value="${escapeHtml(tab.fl || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>Detak Jantung</label>
                    <div class="input-group">
                        <input type="number" class="form-control usg-field" name="${prefix}_heart_rate" value="${escapeHtml(tab.heart_rate || '')}">
                        <div class="input-group-append"><span class="input-group-text">x/menit</span></div>
                    </div>
                </div>
            </div>

            ${this.renderTwinFetusFields(prefix, tab)}

            <h5 class="mt-3 mb-2">Plasenta & Ketuban</h5>
            ${this.renderTwinTypeFields(prefix, tab)}
            <div class="form-row">
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Lokasi Plasenta</label>
                    <div class="d-flex gap-2 flex-wrap">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_placenta" id="${prefix}-anterior" value="anterior" ${tab.placenta === 'anterior' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-anterior">Anterior</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_placenta" id="${prefix}-posterior" value="posterior" ${tab.placenta === 'posterior' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-posterior">Posterior</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_placenta" id="${prefix}-fundus" value="fundus" ${tab.placenta === 'fundus' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-fundus">Fundus</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="${prefix}_placenta" id="${prefix}-lateral" value="lateral" ${tab.placenta === 'lateral' ? 'checked' : ''}>
                            <label class="custom-control-label" for="${prefix}-lateral">Lateral</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-6">
                    <label>Plasenta Previa</label>
                    <input type="text" class="form-control usg-field" name="${prefix}_placenta_previa" placeholder="Jika ada, sebutkan..." value="${escapeHtml(tab.placenta_previa || '')}">
                </div>
            </div>

            <div class="form-row">
                ${this.renderFluidField(prefix, tab)}
                <div class="form-group col-md-4">
                    <label>Taksiran Berat Janin (EFW)</label>
                    <div class="input-group">
                        <input type="text" class="form-control usg-field" name="${prefix}_efw" placeholder="gram" value="${escapeHtml(tab.efw || '')}">
                        <div class="input-group-append"><span class="input-group-text">gram</span></div>
                    </div>
                </div>
                <div class="form-group col-md-4">
                    <label>Hari Perkiraan Lahir (HPL)</label>
                    <input type="date" class="form-control usg-field" name="${prefix}_edd" id="${prefix}-edd-input" value="${escapeHtml(tab.edd || '')}" onchange="window.calculateFromEDD && window.calculateFromEDD('${prefix}')">
                </div>
            </div>

            <div class="form-row">
                <div class="form-group col-md-4">
                    <label>HPHT/LMP <small class="text-muted">(dari HPL)</small></label>
                    <input type="date" class="form-control usg-field" name="${prefix}_lmp" id="${prefix}-lmp-calculated" value="${escapeHtml(tab.lmp || '')}" readonly style="background-color: #f8f9fa;">
                </div>
                <div class="form-group col-md-4">
                    <label>Usia Kehamilan <small class="text-muted">(dari HPL)</small></label>
                    <input type="text" class="form-control" id="${prefix}-ga-calculated" value="${escapeHtml(tab.ga_from_edd || '')}" readonly style="background-color: #f8f9fa;" placeholder="Otomatis dari HPL">
                </div>
            </div>

            <div class="form-group">
                <label>Catatan</label>
                <textarea class="form-control usg-field" name="${prefix}_notes" rows="2" placeholder="Catatan tambahan...">${escapeHtml(tab.notes || '')}</textarea>
            </div>
        `;
    },

    /**
     * Render Screening (18-23 weeks)
     */
    renderScreening(data) {
        const saved = data.screening || {};
        // A new screening follows the trimester 2 tab; a filled single checklist stays visible.
        const isTwins = saved.fetus_count
            ? saved.fetus_count === 'multiple'
            : data.trimester_2?.fetus_count === 'multiple' && !SCREENING_FIELDS.some(name => saved[name]);
        const scr = { ...this.screeningValues(data), fetus_count: isTwins ? 'multiple' : 'single' };
        const twins = scr.fetuses || {};

        return `
            <h4 class="mb-3">SKRINING KELAINAN KONGENITAL (18-23 minggu)</h4>
            ${this.renderSecondTrimesterFields('scr', scr)}

            <h4 class="mt-4 pt-3 mb-3 border-top">Checklist Skrining</h4>
            <div class="scr-single-format">
                ${this.renderScreeningChecklist('scr', scr)}
            </div>

            <div class="scr-multiple-format" style="display:none;">
                <div class="form-row">
                    ${['a', 'b'].map(key => `
                        <div class="col-md-6 mb-3">
                            <div class="border rounded p-3 h-100 bg-light">
                                <h6 class="font-weight-bold text-primary mb-3">Janin ${key.toUpperCase()}</h6>
                                ${this.renderScreeningChecklist(`scr_${key}`, twins[key] || {})}
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    },

    /**
     * Saved values of the screening tab. A screening saved before staff v572 (no `bpd` key) has its
     * measurements on the trimester 2 tab of the same scan (same rule: backend services/ScreeningTab.js).
     */
    screeningValues(data) {
        const scr = data.screening || {};
        const t2 = data.trimester_2;
        if ('bpd' in scr || !t2 || data.current_trimester !== 'screening') return scr;
        if (t2.date && scr.date && t2.date !== scr.date) return scr;
        const filled = Object.fromEntries(Object.entries(scr).filter(([, value]) => value !== '' && value !== undefined));
        const twin = (key) => {
            const own = scr.fetuses?.[key] || {};
            const measured = t2.fetuses?.[key] || {};
            return { ...measured, ...own, gender: own.gender || measured.gender || '' };
        };
        return { ...t2, ...filled, fetuses: { a: twin('a'), b: twin('b') } };
    },

    /**
     * Checklist and conclusion of one fetus. Field names: `${prefix}_hemisphere`, ...
     */
    renderScreeningChecklist(prefix, scr) {
        const escapeHtml = (str) => str ? String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;') : '';
        const idOf = (name) => `${prefix}_${name}`.replace(/_/g, '-');
        const checkbox = (name, label, extraClass = '', isItem = false) => `
                <div class="custom-control custom-checkbox${extraClass}">
                    <input type="checkbox" class="custom-control-input usg-field${isItem ? ' scr-item' : ''}" id="${idOf(name)}" name="${prefix}_${name}" ${scr[name] ? 'checked' : ''}${isItem ? ' onchange="window.syncScreeningAll(this)"' : ''}>
                    <label class="custom-control-label" for="${idOf(name)}">${label}</label>
                </div>`;
        const allTicked = SCREENING_GROUPS.every(([, items]) => items.every(([name]) => scr[name]));

        return `
            <div class="scr-checklist">
                <div class="custom-control custom-checkbox">
                    <input type="checkbox" class="custom-control-input usg-field scr-select-all" id="${idOf('select_all')}" onchange="window.toggleScreeningAll(this)"${allTicked ? ' checked' : ''}>
                    <label class="custom-control-label text-primary" for="${idOf('select_all')}">Pilih semua</label>
                </div>
            ${SCREENING_GROUPS.map(([title, items]) => `
            <h5 class="mt-3 mb-2">${title}</h5>
            <div class="form-group">${items.map(([name, label]) => checkbox(name, label, '', true)).join('')}
            </div>`).join('')}
            </div>

            <h5 class="mt-3 mb-2">KESIMPULAN</h5>
            <div class="form-group">
                ${checkbox('no_anomaly', 'Tidak ditemukan kelainan', ' mb-3')}
                ${checkbox('suspect', 'Kecurigaan')}
                <div class="mt-2">
                    <textarea class="form-control usg-field" name="${prefix}_suspect_notes" rows="3" placeholder="Jelaskan kecurigaan jika ada...">${escapeHtml(scr.suspect_notes)}</textarea>
                </div>
            </div>
        `;
    },

    /**
     * Render Trimester 3 (28+ weeks)
     */
    renderTrimester3(data) {
        const t3 = data.trimester_3 || {};
        const escapeHtml = (str) => str ? String(str).replace(/"/g, '&quot;') : '';

        return `
            <h4 class="mb-3">BIOMETRI JANIN - Trimester Ketiga (28+ minggu)</h4>
            <div class="form-row">
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Tanggal</label>
                    <input type="date" class="form-control usg-field" name="t3_date" value="${escapeHtml(t3.date || '')}">
                </div>
                <div class="form-group col-md-4">
                    <label class="font-weight-bold">Jumlah Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_fetus_count" id="t3-single" value="single" ${(t3.fetus_count || 'single') === 'single' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('t3')">
                            <label class="custom-control-label" for="t3-single">Tunggal</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_fetus_count" id="t3-multiple" value="multiple" ${t3.fetus_count === 'multiple' ? 'checked' : ''} onchange="window.toggleUSGMultipleFormat && window.toggleUSGMultipleFormat('t3')">
                            <label class="custom-control-label" for="t3-multiple">Multipel</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-4 t3-single-format">
                    <label class="font-weight-bold">Jenis Kelamin</label>
                    <div class="d-flex flex-wrap gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_gender" id="t3-male" value="male" ${t3.gender === 'male' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-male">Laki-laki</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_gender" id="t3-female" value="female" ${t3.gender === 'female' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-female">Perempuan</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_gender" id="t3-gender-not-visible" value="not_visible" ${t3.gender === 'not_visible' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-gender-not-visible">Tidak tampak</label>
                        </div>
                    </div>
                </div>
            </div>

            <div class="form-row t3-single-format">
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Letak Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_fetus_lie" id="t3-longitudinal" value="longitudinal" ${t3.fetus_lie === 'longitudinal' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-longitudinal">Membujur</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_fetus_lie" id="t3-transverse" value="transverse" ${t3.fetus_lie === 'transverse' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-transverse">Melintang</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_fetus_lie" id="t3-oblique" value="oblique" ${t3.fetus_lie === 'oblique' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-oblique">Oblique</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Presentasi Janin</label>
                    <div class="d-flex gap-3">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_presentation" id="t3-cephalic" value="cephalic" ${t3.presentation === 'cephalic' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-cephalic">Kepala</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_presentation" id="t3-breech" value="breech" ${t3.presentation === 'breech' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-breech">Bokong</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_presentation" id="t3-shoulder" value="shoulder" ${t3.presentation === 'shoulder' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-shoulder">Bahu/Punggung</label>
                        </div>
                    </div>
                </div>
            </div>

            <h5 class="mt-3 mb-2 t3-single-format">Biometri</h5>
            <div class="form-row t3-single-format">
                <div class="form-group col-md-3">
                    <label>BPD</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="t3_bpd" value="${escapeHtml(t3.bpd || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>AC</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="t3_ac" value="${escapeHtml(t3.ac || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>FL</label>
                    <div class="input-group">
                        <input type="number" step="0.1" class="form-control usg-field" name="t3_fl" value="${escapeHtml(t3.fl || '')}">
                        <div class="input-group-append"><span class="input-group-text">minggu</span></div>
                    </div>
                </div>
                <div class="form-group col-md-3">
                    <label>Detak Jantung</label>
                    <div class="input-group">
                        <input type="number" class="form-control usg-field" name="t3_heart_rate" value="${escapeHtml(t3.heart_rate || '')}">
                        <div class="input-group-append"><span class="input-group-text">x/menit</span></div>
                    </div>
                </div>
            </div>

            ${this.renderTwinFetusFields('t3', t3)}

            <h5 class="mt-3 mb-2">Plasenta & Ketuban</h5>
            ${this.renderTwinTypeFields('t3', t3)}
            <div class="form-row">
                <div class="form-group col-md-6">
                    <label class="font-weight-bold">Lokasi Plasenta</label>
                    <div class="d-flex gap-2 flex-wrap">
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_placenta" id="t3-anterior" value="anterior" ${t3.placenta === 'anterior' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-anterior">Anterior</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_placenta" id="t3-posterior" value="posterior" ${t3.placenta === 'posterior' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-posterior">Posterior</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_placenta" id="t3-fundus" value="fundus" ${t3.placenta === 'fundus' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-fundus">Fundus</label>
                        </div>
                        <div class="custom-control custom-radio mr-4">
                            <input type="radio" class="custom-control-input usg-field" name="t3_placenta" id="t3-lateral" value="lateral" ${t3.placenta === 'lateral' ? 'checked' : ''}>
                            <label class="custom-control-label" for="t3-lateral">Lateral</label>
                        </div>
                    </div>
                </div>
                <div class="form-group col-md-6">
                    <label>Plasenta Previa</label>
                    <input type="text" class="form-control usg-field" name="t3_placenta_previa" placeholder="Jika ada..." value="${escapeHtml(t3.placenta_previa || '')}">
                </div>
            </div>

            <div class="form-row">
                ${this.renderFluidField('t3', t3)}
                <div class="form-group col-md-4">
                    <label>EFW</label>
                    <div class="input-group">
                        <input type="text" class="form-control usg-field" name="t3_efw" value="${escapeHtml(t3.efw || '')}">
                        <div class="input-group-append"><span class="input-group-text">gram</span></div>
                    </div>
                </div>
                <div class="form-group col-md-4">
                    <label>Hari Perkiraan Lahir (HPL)</label>
                    <input type="date" class="form-control usg-field" name="t3_edd" id="t3-edd-input" value="${escapeHtml(t3.edd || '')}" onchange="window.calculateFromEDD && window.calculateFromEDD('t3')">
                </div>
            </div>

            <div class="form-row">
                <div class="form-group col-md-4">
                    <label>HPHT/LMP <small class="text-muted">(dari HPL)</small></label>
                    <input type="date" class="form-control usg-field" name="t3_lmp" id="t3-lmp-calculated" value="${escapeHtml(t3.lmp || '')}" readonly style="background-color: #f8f9fa;">
                </div>
                <div class="form-group col-md-4">
                    <label>Usia Kehamilan <small class="text-muted">(dari HPL)</small></label>
                    <input type="text" class="form-control" id="t3-ga-calculated" value="${escapeHtml(t3.ga_from_edd || '')}" readonly style="background-color: #f8f9fa;" placeholder="Otomatis dari HPL">
                </div>
            </div>

            <div class="form-group">
                <label class="font-weight-bold">Stripping of membrane</label>
                <div class="d-flex gap-3">
                    <div class="custom-control custom-radio mr-4">
                        <input type="radio" class="custom-control-input usg-field" name="t3_membrane_sweep" id="t3-sweep-no" value="no" ${(t3.membrane_sweep || 'no') === 'no' ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-sweep-no">Tidak</label>
                    </div>
                    <div class="custom-control custom-radio mr-4">
                        <input type="radio" class="custom-control-input usg-field" name="t3_membrane_sweep" id="t3-sweep-success" value="successful" ${t3.membrane_sweep === 'successful' ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-sweep-success">Berhasil</label>
                    </div>
                    <div class="custom-control custom-radio mr-4">
                        <input type="radio" class="custom-control-input usg-field" name="t3_membrane_sweep" id="t3-sweep-fail" value="failed" ${t3.membrane_sweep === 'failed' ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-sweep-fail">Gagal</label>
                    </div>
                </div>
            </div>

            <h5 class="mt-4 mb-2">Rencana Kontrasepsi</h5>
            <div class="row">
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_steril" id="t3-contra-steril" ${(t3.contraception || []).includes('steril') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-steril">Steril (Tubektomi Bilateral)</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_iud" id="t3-contra-iud" ${(t3.contraception || []).includes('iud') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-iud">Intra-Uterine Device (IUD)</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_iud_mirena" id="t3-contra-iud-mirena" ${(t3.contraception || []).includes('iud_mirena') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-iud-mirena">IUD Mirena (hormonal)</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_implant" id="t3-contra-implant" ${(t3.contraception || []).includes('implant') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-implant">Implant</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_injection" id="t3-contra-injection" ${(t3.contraception || []).includes('injection') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-injection">Suntik KB 3 bulan</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_pill" id="t3-contra-pill" ${(t3.contraception || []).includes('pill') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-pill">Pil KB</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_condom" id="t3-contra-condom" ${(t3.contraception || []).includes('condom') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-condom">Kondom</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_vasectomy" id="t3-contra-vasectomy" ${(t3.contraception || []).includes('vasectomy') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-vasectomy">Vasektomi</label>
                    </div>
                </div>
                <div class="col-md-6">
                    <div class="custom-control custom-checkbox">
                        <input type="checkbox" class="custom-control-input usg-field" name="t3_contra_none" id="t3-contra-none" ${(t3.contraception || []).includes('none') ? 'checked' : ''}>
                        <label class="custom-control-label" for="t3-contra-none">Tanpa kontrasepsi (riwayat infertil)</label>
                    </div>
                </div>
            </div>


        `;
    },

    /**
     * Save USG data
     */
    async save(state) {
        try {
            console.log('[USG Obstetri] Saving USG data...');

            // Collect data from all trimester forms
            const data = {
                trimester_1: this.collectTrimester1Data(),
                trimester_2: this.collectTrimester2Data(),
                screening: this.collectScreeningData(),
                trimester_3: this.collectTrimester3Data()
            };

            let persistResult = null;
            if (state && typeof state.saveRecord === 'function') {
                persistResult = await state.saveRecord('usg', data);
                if (persistResult && persistResult.success === false) {
                    return {
                        success: false,
                        error: persistResult.error || 'Gagal menyimpan data USG'
                    };
                }
            }

            return {
                success: true,
                data: data,
                persisted: Boolean(persistResult)
            };

        } catch (error) {
            console.error('[USG Obstetri] Save failed:', error);
            return {
                success: false,
                error: error.message
            };
        }
    },

    collectTwinType(prefix, count) {
        if (count !== 'multiple') return {};
        return {
            chorionicity: document.querySelector(`input[name="${prefix}_chorionicity"]:checked`)?.value || '',
            amnionicity: document.querySelector(`input[name="${prefix}_amnionicity"]:checked`)?.value || ''
        };
    },

    collectFluid(prefix) {
        const fluid = document.querySelector(`input[name="${prefix}_amniotic_fluid"]:checked`)?.value || '';
        return {
            amniotic_fluid: fluid,
            afi: fluid === 'afi' ? (document.querySelector(`[name="${prefix}_afi"]`)?.value || '') : ''
        };
    },

    collectTrimester1Data() {
        const embryoCount = document.querySelector('input[name="t1_embryo_count"]:checked')?.value;

        return {
            date: document.querySelector('[name="t1_date"]')?.value,
            embryo_count: embryoCount,
            ...this.collectSizeDating('t1'),
            heart_rate: document.querySelector('[name="t1_heart_rate"]')?.value,
            ...this.collectTwinType('t1', embryoCount),
            embryos: embryoCount === 'multiple' ? this.collectTwinFirstTrimesterData('t1') : undefined,
            implantation: document.querySelector('input[name="t1_implantation"]:checked')?.value,
            edd: document.querySelector('[name="t1_edd"]')?.value,
            lmp: document.querySelector('[name="t1_lmp"]')?.value,
            ga_from_edd: document.getElementById('t1-ga-calculated')?.value,
            nt: document.querySelector('[name="t1_nt"]')?.value,
            notes: document.querySelector('[name="t1_notes"]')?.value
        };
    },

    collectTrimester2Data() {
        return this.collectSecondTrimester('t2');
    },

    collectSecondTrimester(prefix) {
        const fetusCount = document.querySelector(`input[name="${prefix}_fetus_count"]:checked`)?.value;

        return {
            date: document.querySelector(`[name="${prefix}_date"]`)?.value,
            fetus_count: fetusCount,
            gender: document.querySelector(`input[name="${prefix}_gender"]:checked`)?.value,
            fetus_lie: document.querySelector(`input[name="${prefix}_fetus_lie"]:checked`)?.value,
            presentation: document.querySelector(`input[name="${prefix}_presentation"]:checked`)?.value,
            bpd: document.querySelector(`[name="${prefix}_bpd"]`)?.value,
            ac: document.querySelector(`[name="${prefix}_ac"]`)?.value,
            fl: document.querySelector(`[name="${prefix}_fl"]`)?.value,
            heart_rate: document.querySelector(`[name="${prefix}_heart_rate"]`)?.value,
            fetuses: fetusCount === 'multiple' ? this.collectTwinFetusData(prefix) : undefined,
            placenta: document.querySelector(`input[name="${prefix}_placenta"]:checked`)?.value,
            placenta_previa: document.querySelector(`[name="${prefix}_placenta_previa"]`)?.value,
            ...this.collectTwinType(prefix, fetusCount),
            ...this.collectFluid(prefix),
            efw: document.querySelector(`[name="${prefix}_efw"]`)?.value,
            edd: document.querySelector(`[name="${prefix}_edd"]`)?.value,
            lmp: document.querySelector(`[name="${prefix}_lmp"]`)?.value,
            ga_from_edd: document.getElementById(`${prefix}-ga-calculated`)?.value,
            notes: document.querySelector(`[name="${prefix}_notes"]`)?.value
        };
    },

    collectScreeningData() {
        const checklist = (prefix) => {
            const data = { suspect_notes: document.querySelector(`[name="${prefix}_suspect_notes"]`)?.value || '' };
            SCREENING_FIELDS.forEach(name => {
                data[name] = document.querySelector(`[name="${prefix}_${name}"]`)?.checked || false;
            });
            return data;
        };
        const measured = this.collectSecondTrimester('scr');

        return {
            ...measured,
            // Always present: this key says that the tab holds its own measurements.
            bpd: measured.bpd || '',
            ...checklist('scr'),
            fetuses: measured.fetuses && {
                a: { ...measured.fetuses.a, ...checklist('scr_a') },
                b: { ...measured.fetuses.b, ...checklist('scr_b') }
            }
        };
    },

    collectTrimester3Data() {
        const contraception = [];
        ['steril', 'iud', 'iud_mirena', 'implant', 'injection', 'pill', 'condom', 'vasectomy', 'none'].forEach(method => {
            if (document.querySelector(`[name="t3_contra_${method}"]`)?.checked) {
                contraception.push(method);
            }
        });

        const fetusCount = document.querySelector('input[name="t3_fetus_count"]:checked')?.value;

        return {
            date: document.querySelector('[name="t3_date"]')?.value,
            fetus_count: fetusCount,
            gender: document.querySelector('input[name="t3_gender"]:checked')?.value,
            fetus_lie: document.querySelector('input[name="t3_fetus_lie"]:checked')?.value,
            presentation: document.querySelector('input[name="t3_presentation"]:checked')?.value,
            bpd: document.querySelector('[name="t3_bpd"]')?.value,
            ac: document.querySelector('[name="t3_ac"]')?.value,
            fl: document.querySelector('[name="t3_fl"]')?.value,
            heart_rate: document.querySelector('[name="t3_heart_rate"]')?.value,
            fetuses: fetusCount === 'multiple' ? this.collectTwinFetusData('t3') : undefined,
            placenta: document.querySelector('input[name="t3_placenta"]:checked')?.value,
            placenta_previa: document.querySelector('[name="t3_placenta_previa"]')?.value,
            ...this.collectTwinType('t3', fetusCount),
            ...this.collectFluid('t3'),
            efw: document.querySelector('[name="t3_efw"]')?.value,
            edd: document.querySelector('[name="t3_edd"]')?.value,
            lmp: document.querySelector('[name="t3_lmp"]')?.value,
            ga_from_edd: document.getElementById('t3-ga-calculated')?.value,
            membrane_sweep: document.querySelector('input[name="t3_membrane_sweep"]:checked')?.value,
            contraception: contraception
        };
    },

    // Photo helper methods
    renderPhotosGrid(photos) {
        console.log('[USG Obstetri] renderPhotosGrid called with:', photos);
        if (!photos || photos.length === 0) {
            console.log('[USG Obstetri] renderPhotosGrid - no photos, showing placeholder');
            return '<div class="col-12"><p class="text-muted">Belum ada foto USG</p></div>';
        }
        console.log('[USG Obstetri] renderPhotosGrid - rendering', photos.length, 'photos');
        return photos.map((photo, index) => `
            <div class="col-md-3 col-sm-4 col-6 mb-3">
                <div class="card h-100">
                    <a ${linkAttributes(photo.url)}>
                        <img ${imageAttributes(photo.url)} class="card-img-top" alt="${photo.name}" style="height: 120px; object-fit: cover;">
                    </a>
                    <div class="card-body p-2">
                        <small class="text-truncate d-block">${photo.name}</small>
                        <div class="btn-group btn-group-sm mt-1">
                            <button type="button" class="btn btn-info btn-xs usg-read-photo" data-url="${photo.url}" title="Baca data dari foto ini">
                                <i class="fas fa-magic"></i>
                            </button>
                            <button type="button" class="btn btn-danger btn-xs usg-remove-photo" data-index="${index}" title="Hapus foto">
                                <i class="fas fa-trash"></i>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `).join('');
    },

    /**
     * Show toast notification (non-blocking)
     */
    showToast(message, type = 'info') {
        if (typeof window.showSundayClinicNotice === 'function') {
            return window.showSundayClinicNotice(type, message, 3000);
        }
        if (typeof window.showToast === 'function') {
            return window.showToast(type, message);
        }
        console.log(`[USG ${type}] ${message}`);
    },

    async handlePhotoUpload(event) {
        const files = Array.from(event.target.files);
        if (files.length === 0) return;

        const maxSize = 10 * 1024 * 1024;
        for (const file of files) {
            if (file.size > maxSize) {
                this.showToast(`File ${file.name} terlalu besar. Maksimal 10MB.`, 'error');
                return;
            }
        }

        const label = event.target.nextElementSibling;
        const originalLabel = label.textContent;
        label.textContent = 'Mengupload...';

        try {
            const formData = new FormData();
            files.forEach(file => formData.append('files', file));

            const token = window.getToken?.() || '';
            const response = await fetch('/api/usg-photos/upload', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` },
                body: formData
            });

            if (!response.ok) throw new Error('Upload failed');

            const result = await response.json();
            const photosData = document.getElementById('usg-photos-data');
            let currentPhotos = [];
            try {
                currentPhotos = JSON.parse(photosData.value.replace(/&quot;/g, '"') || '[]');
            } catch (e) { currentPhotos = []; }

            const updatedPhotos = [...currentPhotos, ...result.files];
            photosData.value = JSON.stringify(updatedPhotos).replace(/"/g, '&quot;');

            const grid = document.getElementById('usg-photos-grid');
            if (grid) {
                grid.innerHTML = this.renderPhotosGrid(updatedPhotos);
                this.initPhotoRemoveHandlers();
            }

            await this.savePhotosToDatabase(updatedPhotos);

            event.target.value = '';
            label.textContent = originalLabel;
            this.showToast(`${result.files.length} foto berhasil diupload!`, 'success');
        } catch (error) {
            console.error('Upload error:', error);
            this.showToast('Gagal upload foto.', 'error');
            label.textContent = originalLabel;
        }
    },

    async removePhoto(index) {
        if (!confirm('Hapus foto ini?')) return;

        const photosData = document.getElementById('usg-photos-data');
        let photos = [];
        try {
            photos = JSON.parse(photosData.value.replace(/&quot;/g, '"') || '[]');
        } catch (e) { photos = []; }

        photos.splice(index, 1);
        photosData.value = JSON.stringify(photos).replace(/"/g, '&quot;');

        const grid = document.getElementById('usg-photos-grid');
        if (grid) {
            grid.innerHTML = this.renderPhotosGrid(photos);
            this.initPhotoRemoveHandlers();
        }

        await this.savePhotosToDatabase(photos);
    },

    initPhotoRemoveHandlers() {
        const self = this;
        document.querySelectorAll('.usg-remove-photo').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const index = parseInt(e.currentTarget.dataset.index);
                self.removePhoto(index);
            });
        });

        // Add handler for "Baca Data" buttons
        document.querySelectorAll('.usg-read-photo').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                // Store button reference BEFORE async operations (e.currentTarget becomes null after await)
                const button = e.currentTarget;
                const url = button.dataset.url;
                if (!url) return;

                // Get current trimester
                const activeTab = document.querySelector('.trimester-selector .btn.active input');
                const trimester = activeTab?.value || 'second';

                // Show loading on button
                const originalHtml = button.innerHTML;
                button.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                button.disabled = true;

                try {
                    const token = window.getToken?.() || '';
                    const response = await fetch('/api/usg-reader/analyze-url', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${token}`
                        },
                        body: JSON.stringify({
                            imageUrl: url,
                            trimester: trimester,
                            type: 'obstetri'
                        })
                    });

                    const result = await response.json();

                    if (result.success) {
                        // Store and apply result
                        window._usgReaderResult = result.data;
                        window.applyUSGData();
                    } else {
                        self.showToast('Gagal membaca foto: ' + result.message, 'error');
                    }
                } catch (error) {
                    console.error('USG Reader error:', error);
                    self.showToast('Error: ' + error.message, 'error');
                } finally {
                    button.innerHTML = originalHtml;
                    button.disabled = false;
                }
            });
        });
    },

    async savePhotosToDatabase(photos) {
        try {
            const { default: stateManager } = await import('../../utils/state-manager.js');
            const state = stateManager.getState();
            const patientId = state.derived?.patientId || state.recordData?.patientId || state.patientData?.id;
            const mrId = state.currentMrId || state.recordData?.mrId || state.recordData?.mr_id;

            if (!patientId || !mrId) return;

            const token = window.getToken?.() || '';
            if (!token) return;

            // Get existing USG data
            const { getMedicalRecordContext } = await import('../../utils/helpers.js');
            const context = getMedicalRecordContext(state, 'usg');
            const existingData = context?.data || {};

            const { default: apiClient } = await import('../../utils/api-client.js');
            await apiClient.saveSection(mrId, 'usg', { ...existingData, photos });
            console.log('[USG Obstetri] Photos saved to database (with auto-publish)');
        } catch (error) {
            console.error('[USG Obstetri] Error saving photos:', error);
            throw error;
        }
    },

    /**
     * After render hook - setup event handlers
     */
    afterRender() {
        console.log('[USG Obstetri] afterRender called');
        const self = this; // Preserve reference

        // Setup global toast function for window functions to use
        if (!window.showUSGToast) {
            window.showUSGToast = (message, type) => self.showToast(message, type);
        }

        // Setup USG Reader Modal function
        if (!window.showUSGReaderModal) {
            window.showUSGReaderModal = function() {
                // Get current trimester from active tab
                const activeTab = document.querySelector('.trimester-selector .btn.active input');
                const currentTrimester = activeTab?.value || 'second';

                // Create modal if not exists
                let modal = document.getElementById('usgReaderModal');
                if (!modal) {
                    modal = document.createElement('div');
                    modal.id = 'usgReaderModal';
                    modal.className = 'modal fade';
                    modal.innerHTML = `
                        <div class="modal-dialog modal-lg">
                            <div class="modal-content">
                                <div class="modal-header bg-info text-white">
                                    <h5 class="modal-title"><i class="fas fa-magic mr-2"></i>Baca Data dari Foto USG</h5>
                                    <button type="button" class="close text-white" data-dismiss="modal">&times;</button>
                                </div>
                                <div class="modal-body">
                                    <div class="alert alert-info">
                                        <i class="fas fa-info-circle mr-2"></i>
                                        Upload foto USG dan AI akan membaca data pengukuran secara otomatis.
                                    </div>

                                    <div class="form-group">
                                        <label class="font-weight-bold">Trimester</label>
                                        <select class="form-control" id="usg-reader-trimester">
                                            <option value="first">Trimester 1 (1-13 minggu)</option>
                                            <option value="second">Trimester 2 (14-27 minggu)</option>
                                            <option value="screening">Skrining Kongenital (18-23 minggu)</option>
                                            <option value="third">Trimester 3 (28+ minggu)</option>
                                        </select>
                                    </div>

                                    <div class="form-group">
                                        <label class="font-weight-bold">Upload Foto USG</label>
                                        <div class="custom-file">
                                            <input type="file" class="custom-file-input" id="usg-reader-file" accept="image/*">
                                            <label class="custom-file-label" for="usg-reader-file">Pilih foto...</label>
                                        </div>
                                    </div>

                                    <div id="usg-reader-preview" class="text-center mb-3" style="display:none;">
                                        <img id="usg-reader-preview-img" src="" class="img-fluid rounded" style="max-height: 300px;">
                                    </div>

                                    <div id="usg-reader-result" style="display:none;">
                                        <hr>
                                        <h6 class="font-weight-bold text-success"><i class="fas fa-check-circle mr-2"></i>Data Ditemukan:</h6>
                                        <div id="usg-reader-data" class="bg-light p-3 rounded"></div>
                                    </div>

                                    <div id="usg-reader-loading" style="display:none;" class="text-center py-4">
                                        <div class="spinner-border text-info" role="status"></div>
                                        <p class="mt-2 text-muted">AI sedang membaca foto...</p>
                                    </div>
                                </div>
                                <div class="modal-footer">
                                    <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                                    <button type="button" class="btn btn-info" id="btn-analyze-usg" onclick="window.analyzeUSGPhoto()" disabled>
                                        <i class="fas fa-search mr-1"></i>Analisis Foto
                                    </button>
                                    <button type="button" class="btn btn-success" id="btn-apply-usg" onclick="window.applyUSGData()" style="display:none;">
                                        <i class="fas fa-check mr-1"></i>Terapkan ke Form
                                    </button>
                                </div>
                            </div>
                        </div>
                    `;
                    document.body.appendChild(modal);

                    // Setup file input change handler
                    document.getElementById('usg-reader-file').addEventListener('change', function(e) {
                        const file = e.target.files[0];
                        if (file) {
                            e.target.nextElementSibling.textContent = file.name;
                            document.getElementById('btn-analyze-usg').disabled = false;

                            // Show preview
                            const reader = new FileReader();
                            reader.onload = function(ev) {
                                document.getElementById('usg-reader-preview-img').src = ev.target.result;
                                document.getElementById('usg-reader-preview').style.display = 'block';
                            };
                            reader.readAsDataURL(file);
                        }
                    });
                }

                // Set current trimester in modal
                document.getElementById('usg-reader-trimester').value = currentTrimester;

                // Reset state
                document.getElementById('usg-reader-result').style.display = 'none';
                document.getElementById('usg-reader-loading').style.display = 'none';
                document.getElementById('btn-apply-usg').style.display = 'none';

                $(modal).modal('show');
            };
        }

        // Analyze USG photo function
        if (!window.analyzeUSGPhoto) {
            window.analyzeUSGPhoto = async function() {
                const fileInput = document.getElementById('usg-reader-file');
                const trimester = document.getElementById('usg-reader-trimester').value;

                if (!fileInput.files[0]) {
                    window.showUSGToast('Pilih foto terlebih dahulu', 'warning');
                    return;
                }

                // Show loading
                document.getElementById('usg-reader-loading').style.display = 'block';
                document.getElementById('usg-reader-result').style.display = 'none';
                document.getElementById('btn-analyze-usg').disabled = true;

                try {
                    const formData = new FormData();
                    formData.append('image', fileInput.files[0]);
                    formData.append('trimester', trimester);
                    formData.append('type', 'obstetri');

                    const token = window.getToken?.() || '';
                    const response = await fetch('/api/usg-reader/analyze', {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${token}` },
                        body: formData
                    });

                    const result = await response.json();

                    if (result.success) {
                        // Store result for apply
                        window._usgReaderResult = result.data;

                        // Display result
                        const dataDiv = document.getElementById('usg-reader-data');
                        dataDiv.innerHTML = formatUSGResult(result.data);

                        document.getElementById('usg-reader-result').style.display = 'block';
                        document.getElementById('btn-apply-usg').style.display = 'inline-block';
                    } else {
                        window.showUSGToast('Gagal menganalisis foto: ' + result.message, 'error');
                    }
                } catch (error) {
                    console.error('USG Reader error:', error);
                    window.showUSGToast('Error: ' + error.message, 'error');
                } finally {
                    document.getElementById('usg-reader-loading').style.display = 'none';
                    document.getElementById('btn-analyze-usg').disabled = false;
                }
            };
        }

        // Apply USG data to form
        if (!window.applyUSGData) {
            window.applyUSGData = function() {
                const data = window._usgReaderResult;
                if (!data || !data.formData) return;

                const formData = data.formData;
                const trimester = data.trimester;

                // Switch to correct trimester tab
                const trimesterBtn = document.querySelector(`.trimester-selector .btn input[value="${trimester}"]`);
                if (trimesterBtn) {
                    trimesterBtn.closest('.btn').click();
                }

                // Wait for tab switch, then fill form
                setTimeout(() => {
                    for (const [key, value] of Object.entries(formData)) {
                        if (!value || key === 'type' || key === 'trimester') continue;

                        // Find the input field
                        const input = document.querySelector(`[name="${key}"]`);
                        if (input) {
                            if (input.type === 'radio') {
                                const radio = document.querySelector(`[name="${key}"][value="${value}"]`);
                                if (radio) radio.checked = true;
                            } else if (input.type === 'checkbox') {
                                input.checked = !!value;
                            } else {
                                input.value = value;
                            }
                        }
                    }

                    if (formData.t1_gs_cm || formData.t1_crl) window.updateFirstTrimesterAge?.('t1');

                    // Setting a radio from code fires no change event
                    ['t1', 't2', 'scr', 't3'].forEach(prefix => window.toggleUSGMultipleFormat?.(prefix));
                    ['t2', 'scr', 't3'].filter(prefix => formData[`${prefix}_afi`]).forEach(prefix => {
                        document.querySelector(`input[name="${prefix}_amniotic_fluid"][value="afi"]`).checked = true;
                        window.toggleUSGFluid(prefix);
                    });

                    // Close modal
                    $('#usgReaderModal').modal('hide');

                    // Show save button
                    const saveBtn = document.getElementById('btn-save-usg');
                    if (saveBtn) saveBtn.style.display = 'inline-block';

                    window.showUSGToast('Data USG berhasil diterapkan. Silakan review dan simpan.', 'success');
                }, 300);
            };
        }

        // Format USG result for display
        function formatUSGResult(data) {
            if (!data || !data.formData) return '<p class="text-muted">Tidak ada data</p>';

            const formData = data.formData;
            const labels = {
                t1_gs_cm: 'Kantung Kehamilan (GS)',
                t1_crl: 'Crown Rump Length (CRL)',
                t1_heart_rate: 'Detak Jantung',
                t1_edd: 'HPL/EDD',
                t1_nt: 'Nuchal Translucency (NT)',
                t2_bpd: 'BPD',
                t2_ac: 'AC',
                t2_fl: 'FL',
                t2_heart_rate: 'Detak Jantung',
                t2_efw: 'Taksiran Berat (EFW)',
                t2_afi: 'AFI',
                t2_edd: 'HPL/EDD',
                t2_presentation: 'Presentasi',
                t2_placenta: 'Plasenta',
                t2_gender: 'Jenis Kelamin',
                scr_bpd: 'BPD',
                scr_ac: 'AC',
                scr_fl: 'FL',
                scr_heart_rate: 'Detak Jantung',
                scr_efw: 'Taksiran Berat (EFW)',
                scr_afi: 'AFI',
                scr_edd: 'HPL/EDD',
                scr_presentation: 'Presentasi',
                scr_placenta: 'Plasenta',
                scr_gender: 'Jenis Kelamin',
                t3_bpd: 'BPD',
                t3_ac: 'AC',
                t3_fl: 'FL',
                t3_heart_rate: 'Detak Jantung',
                t3_efw: 'Taksiran Berat (EFW)',
                t3_afi: 'AFI',
                t3_edd: 'HPL/EDD',
                t3_presentation: 'Presentasi',
                t3_placenta: 'Plasenta',
                t3_gender: 'Jenis Kelamin'
            };

            let html = '<table class="table table-sm table-bordered mb-0">';
            for (const [key, value] of Object.entries(formData)) {
                if (!value || key === 'type' || key === 'trimester' || key.endsWith('_date')) continue;
                const label = labels[key] || key;
                html += `<tr><td class="font-weight-bold">${label}</td><td>${value}</td></tr>`;
            }
            html += '</table>';

            if (data.confidence) {
                html += `<p class="text-muted mt-2 mb-0"><small>Confidence: ${data.confidence.percentage}%</small></p>`;
            }

            return html;
        }

        const photoInput = document.getElementById('usg-photo-upload');
        if (photoInput) {
            console.log('[USG Obstetri] Photo input found, attaching handler');

            // Remove any existing handlers first
            const newInput = photoInput.cloneNode(true);
            photoInput.parentNode.replaceChild(newInput, photoInput);

            newInput.addEventListener('change', (e) => {
                console.log('[USG Obstetri] Photo selected, files:', e.target.files.length);
                self.handlePhotoUpload(e);
            });

            // Update label on file select
            newInput.addEventListener('change', function() {
                const label = this.nextElementSibling;
                if (label && this.files.length > 0) {
                    label.textContent = this.files.length > 1
                        ? `${this.files.length} file dipilih`
                        : this.files[0].name;
                }
            });
        } else {
            console.warn('[USG Obstetri] Photo input not found!');
        }

        // Initialize photo remove handlers
        this.initPhotoRemoveHandlers();

        // Setup field change handlers for save button visibility
        document.querySelectorAll('.usg-field').forEach(field => {
            field.addEventListener('input', () => {
                const btn = document.getElementById('btn-save-usg');
                if (btn) btn.style.display = 'inline-block';
            });
            field.addEventListener('change', () => {
                const btn = document.getElementById('btn-save-usg');
                if (btn) btn.style.display = 'inline-block';
            });
        });
    }
};
