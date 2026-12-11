/**
 * Pregnancy tracker cards (ring, baby size, stats, weekly tip).
 * One renderer for the home page (patient-menu.html) and pregnancy-tracker.html,
 * so both always show the same content. Styles: /styles/pregnancy-tracker-view.css (.pt-view).
 */

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

export function getBabySize(weeks) {
    const sizes = {
        4: { size: 'Biji Poppy', length: '0.1 cm' },
        8: { size: 'Raspberry', length: '1.6 cm' },
        12: { size: 'Jeruk Nipis', length: '5.4 cm' },
        16: { size: 'Alpukat', length: '11.6 cm' },
        20: { size: 'Pisang', length: '16.4 cm' },
        24: { size: 'Jagung Besar', length: '30 cm' },
        28: { size: 'Terong Besar', length: '37.6 cm' },
        32: { size: 'Nangka', length: '42.4 cm' },
        36: { size: 'Pepaya', length: '47.4 cm' },
        40: { size: 'Semangka', length: '51.2 cm' }
    };
    const key = Object.keys(sizes).map(Number).filter(week => week <= Number(weeks || 0)).pop() || 4;
    return sizes[key];
}

export function getDevelopments(weeks) {
    if (weeks >= 36) return ['Bayi mematangkan paru-paru dan refleks menyusu.', 'Posisi kepala biasanya semakin turun.', 'Gerakan tetap perlu dipantau setiap hari.', 'Persiapan persalinan mulai masuk fase akhir.'];
    if (weeks >= 28) return ['Trimester ketiga dimulai dengan pertumbuhan berat badan cepat.', 'Bayi semakin peka pada cahaya dan suara.', 'Pola tidur dan gerak mulai lebih terasa.', 'Kontrol rutin membantu memantau posisi dan cairan ketuban.'];
    if (weeks >= 20) return ['Gerakan bayi biasanya semakin jelas terasa.', 'Pendengaran bayi berkembang dan mulai mengenali suara.', 'Organ utama terus matang minggu demi minggu.', 'USG membantu memantau pertumbuhan dan HPL.'];
    if (weeks >= 14) return ['Trimester kedua biasanya mulai terasa lebih nyaman.', 'Wajah, tangan, dan kaki bayi semakin proporsional.', 'Tulang dan otot berkembang aktif.', 'Nutrisi dan hidrasi tetap penting dijaga.'];
    return ['Organ awal sedang terbentuk.', 'Asam folat dan istirahat cukup sangat penting.', 'Kontrol awal membantu memastikan lokasi dan usia kehamilan.', 'Keluhan ringan tetap perlu dicatat bila mengganggu.'];
}

export function getTip(weeks) {
    if (weeks >= 36) return 'Siapkan tas persalinan dan tetap pantau gerakan bayi. Hubungi klinik jika kontraksi teratur atau cairan ketuban keluar.';
    if (weeks >= 28) return 'Mulai perhatikan pola gerakan harian bayi. Gunakan fitur Gerakan Bayi bila gerakan terasa berbeda dari biasanya.';
    if (weeks >= 20) return 'Jadwalkan kontrol sesuai anjuran dokter dan catat pertanyaan yang muncul sebelum kunjungan.';
    if (weeks >= 14) return 'Jaga aktivitas ringan, asupan protein, dan hidrasi. Dengarkan tubuh jika mulai mudah lelah.';
    return 'Istirahat cukup, konsumsi vitamin sesuai anjuran, dan segera konsultasi bila ada nyeri hebat atau perdarahan.';
}

export function normalizeTrackerData(data) {
    const weeks = (data && data.weeksPregnant) || 0;
    return {
        ...data,
        source: data.source || 'server',
        babySize: data.babySize || getBabySize(weeks),
        developments: data.developments || getDevelopments(weeks),
        tip: data.tip || getTip(weeks)
    };
}

/**
 * HTML for the tracker cards. `linkAttrs(href)` returns the attributes that make a CTA button
 * navigate on the host page (each page has its own navigation helper).
 */
export function renderTrackerCards(data, { linkAttrs } = {}) {
    const attrs = typeof linkAttrs === 'function' ? linkAttrs : (href => `onclick="location.href='${esc(href)}'"`);
    const weeks = Number(data.weeksPregnant || 0);
    const progressPercent = clamp(Number(data.progressPercent || Math.round((weeks / 40) * 100)), 0, 100);
    const radius = 92;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = circumference - (progressPercent / 100) * circumference;
    const babySize = data.babySize || getBabySize(weeks);
    const developments = Array.isArray(data.developments) && data.developments.length
        ? data.developments
        : getDevelopments(weeks);

    return `
      <div class="pt-cards">
        <div class="pt-panel tool-panel pregnancy-ring-card">
            <div class="ring-wrap">
                <svg class="ring-svg" viewBox="0 0 200 200" aria-hidden="true">
                    <circle class="ring-track" cx="100" cy="100" r="${radius}"></circle>
                    <circle class="ring-progress" cx="100" cy="100" r="${radius}" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"></circle>
                </svg>
                <div class="ring-center">
                    <div class="week-kicker">Minggu</div>
                    <div class="week-big">${weeks}</div>
                    <div class="week-sub">${Number(data.daysExtra || 0)} hari · ${progressPercent}%</div>
                </div>
            </div>
            <div class="ring-info">
                <div class="info-kicker">Trimester ${esc(data.trimester || '-')}</div>
                <h3>Ukuran seperti ${esc(babySize.size || '-')}</h3>
                <div class="info-len"><i class="fa-solid fa-ruler"></i> ${babySize.length ? '~' + esc(babySize.length) : 'Estimasi ukuran'}</div>
                <ul class="dev-list">
                    ${developments.slice(0, 4).map(dev => `<li><i class="fa fa-check-circle"></i><span>${esc(dev)}</span></li>`).join('')}
                </ul>
            </div>
        </div>

        <div class="pt-panel tool-panel pt-usg-card" data-pt-usg hidden></div>
        <div class="pt-panel tool-panel pt-usg-card pt-lab-card" data-pt-lab hidden></div>

        <div class="pregnancy-stats-grid">
            <div class="pt-panel tool-panel stat-tile">
                <div>
                    <div class="stat-kicker">Taksiran Persalinan</div>
                    <div class="stat-value">${esc(data.eddFormatted || '-')}</div>
                </div>
                <div class="stat-sub">HPL ${data.source === 'local' ? 'berdasarkan HPHT' : 'dari catatan dokter'}</div>
            </div>
            <div class="pt-panel tool-panel stat-tile">
                <div>
                    <div class="stat-kicker">Sisa Hari</div>
                    <div class="stat-value">${data.daysUntilEdd != null ? Number(data.daysUntilEdd) : '-'}</div>
                </div>
                <div class="stat-sub">menuju persalinan</div>
            </div>
            <div class="pt-panel tool-panel stat-tile">
                <div>
                    <div class="stat-kicker">Progress</div>
                    <div class="stat-value">${progressPercent}%</div>
                </div>
                <div class="stat-sub">dari 40 minggu</div>
            </div>
        </div>

        <div class="pt-panel tool-panel info-block">
            <div class="panel-kicker">Tips Minggu Ini</div>
            <h3>Untuk minggu ke-${weeks || '-'}</h3>
            <p>${esc(data.tip || getTip(weeks))}</p>
            <div class="cta-row">
                <button type="button" class="primary-action soundable" ${attrs('/kick-counter.html')}><i class="fa-solid fa-hand"></i> Gerakan Bayi</button>
                <button type="button" class="ghost-action soundable" ${attrs('/contraction-timer.html')}><i class="fa-solid fa-wave-square"></i> Hitung Kontraksi</button>
                <button type="button" class="ghost-action soundable" ${attrs('/jadwal-vitamin.html')}><i class="fa-solid fa-pills"></i> Jadwal Vitamin</button>
                <button type="button" class="ghost-action soundable" ${attrs('/artikel.html')}><i class="fa-solid fa-book-open"></i> Ruang Baca</button>
                <button type="button" class="ghost-action soundable" ${attrs('/tanya-dokter.html')}><i class="fa-solid fa-comments"></i> Tanya Dokter</button>
            </div>
        </div>
      </div>
    `;
}

const USG_TYPES = 'usg_photo,usg_2d,usg_4d,patient_usg';
const ALBUM_URL = '/album-usg.html';

function dayStart(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** HPHT of the tracked pregnancy (HPL - 280 days), or null. */
export function hphtFromTracker(data) {
    if (data && data.hpht) return dayStart(data.hpht);
    const edd = dayStart(data && data.edd);
    if (!edd) return null;
    edd.setDate(edd.getDate() - 280);
    return edd;
}

/**
 * The patient's newest published USG photos of this pregnancy (on or after its HPHT), newest first.
 * Never throws: any failure returns [] and the card stays hidden.
 */
export async function loadLatestUsg({ token, since, limit = 2 } = {}) {
    if (!token) return [];
    try {
        const response = await fetch('/api/patient-documents/my-documents?type=' + USG_TYPES + '&_t=' + Date.now(), {
            headers: { 'Authorization': 'Bearer ' + token, 'Cache-Control': 'no-cache' }
        });
        if (!response.ok) return [];
        const json = await response.json();
        const docs = json && json.success && Array.isArray(json.documents) ? json.documents : [];
        const when = doc => new Date(doc.published_at || doc.created_at).getTime();
        return docs
            .filter(doc => doc && doc.file_url && Number.isFinite(when(doc)))
            .filter(doc => !since || when(doc) >= since.getTime())
            .sort((a, b) => when(b) - when(a))
            .slice(0, limit);
    } catch (error) {
        return [];
    }
}

function shortDate(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
}

/** Fill the "Foto USG Terakhir" card inside `root` (rendered by renderTrackerCards). */
export function fillUsgCard(root, images, { linkAttrs } = {}) {
    const card = root && root.querySelector('[data-pt-usg]');
    if (!card) return;
    if (!Array.isArray(images) || images.length === 0) {
        card.hidden = true;
        card.innerHTML = '';
        return;
    }
    const attrs = typeof linkAttrs === 'function' ? linkAttrs : (href => `onclick="location.href='${esc(href)}'"`);
    card.innerHTML = `
        <div class="pt-usg-head">
            <div class="panel-kicker">Foto USG Terakhir</div>
            <button type="button" class="pt-usg-more soundable" ${attrs(ALBUM_URL)}>Lainnya <i class="fa-solid fa-chevron-right"></i></button>
        </div>
        <div class="pt-usg-grid${images.length === 1 ? ' is-single' : ''}">
            ${images.map(img => {
                const date = shortDate(img.published_at || img.created_at);
                return `
                <button type="button" class="pt-usg-item soundable" ${attrs(ALBUM_URL)} aria-label="Buka foto USG ${esc(date)}">
                    <img src="${esc(img.file_url)}" alt="Foto USG ${esc(date)}" loading="lazy" decoding="async" onerror="this.closest('.pt-usg-item').classList.add('is-broken')">
                    ${!img.first_viewed_at ? '<span class="pt-usg-new">Baru</span>' : ''}
                    <span class="pt-usg-date">${esc(date)}</span>
                </button>`;
            }).join('')}
        </div>
    `;
    card.hidden = false;
}

const LAB_URL = '/hasil-lab.html';

/**
 * The patient's newest published lab result (any date), or null.
 * Never throws: any failure returns null and the card stays hidden.
 */
export async function loadLatestLab({ token } = {}) {
    if (!token) return null;
    try {
        const response = await fetch('/api/patient-documents/my-documents?type=lab_result&_t=' + Date.now(), {
            headers: { 'Authorization': 'Bearer ' + token, 'Cache-Control': 'no-cache' }
        });
        if (!response.ok) return null;
        const json = await response.json();
        const docs = json && json.success && Array.isArray(json.documents) ? json.documents : [];
        const when = doc => new Date(doc.published_at || doc.created_at).getTime();
        return docs
            .filter(doc => doc && doc.file_url && Number.isFinite(when(doc)))
            .sort((a, b) => when(b) - when(a))[0] || null;
    } catch (error) {
        return null;
    }
}

/** Fill the "Hasil Lab Terakhir" card inside `root`; hidden when there is no result. */
export function fillLabCard(root, doc, { linkAttrs } = {}) {
    const card = root && root.querySelector('[data-pt-lab]');
    if (!card) return;
    if (!doc) {
        card.hidden = true;
        card.innerHTML = '';
        return;
    }
    const attrs = typeof linkAttrs === 'function' ? linkAttrs : (href => `onclick="location.href='${esc(href)}'"`);
    const date = shortDate(doc.published_at || doc.created_at);
    card.innerHTML = `
        <div class="pt-usg-head">
            <div class="panel-kicker">Hasil Lab Terakhir</div>
            <button type="button" class="pt-usg-more soundable" ${attrs(LAB_URL)}>Lainnya <i class="fa-solid fa-chevron-right"></i></button>
        </div>
        <button type="button" class="pt-lab-item soundable" ${attrs(LAB_URL)}>
            <span class="pt-lab-icon"><i class="fa-solid fa-flask"></i></span>
            <span class="pt-lab-text">
                <span class="pt-lab-title">${esc(doc.title || 'Hasil lab')}</span>
                <span class="pt-lab-date">${esc(date)}</span>
            </span>
            ${!doc.first_viewed_at ? '<span class="pt-lab-new">Baru</span>' : ''}
        </button>
    `;
    card.hidden = false;
}
