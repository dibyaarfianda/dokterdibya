/*
 * NIK in the "Profil" window of the portal (Beranda and every tool-shell page): the masked NIK with Isi / Ubah,
 * and the consent for the BPJS check. The same as on /profil.html. Shows nothing while the feature is closed.
 *
 *   mountProfileNik({ token, toast })   after the window is drawn
 */

const VERSION = '20261230segar2';
const FILES = ['/scripts/nik-rules.js', '/scripts/patient-nik-form.js'];

function loadFile(path) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `${path}?v=${VERSION}`;
        script.onload = resolve;
        script.onerror = () => { script.remove(); reject(new Error('NIK form not loaded')); };
        document.head.appendChild(script);
    });
}

let formPromise = null;
function nikForm() {
    if (window.PatientNikForm && window.NikRules) return Promise.resolve(window.PatientNikForm);
    formPromise ||= loadFile(FILES[0]).then(() => loadFile(FILES[1])).then(() => window.PatientNikForm)
        .catch((error) => { formPromise = null; throw error; });
    return formPromise;
}

function box(label) {
    const node = document.createElement('div');
    const title = document.createElement('span');
    title.textContent = label;
    node.append(title);
    return node;
}

function draw(grid, form, state, { token, toast }) {
    grid.querySelectorAll('[data-profile-nik]').forEach(node => node.remove());
    const again = saved => draw(grid, form, saved, { token, toast });

    const number = box('NIK');
    number.dataset.profileNik = 'number';
    number.style.gridColumn = '1 / -1';
    const value = document.createElement('strong');
    const text = state.owner === 'none' ? 'Tidak punya NIK' : (state.nik_masked || 'Belum diisi');
    value.textContent = state.owner === 'mother' ? `${text} (ibu)` : text;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = state.owner ? 'Ubah NIK' : 'Isi NIK';
    edit.style.cssText = 'display:block;min-height:44px;padding:0;border:0;background:none;color:#1f6f64;font:700 14px Inter,sans-serif;text-decoration:underline;cursor:pointer';
    edit.addEventListener('click', () => form.open({
        token, state, onSaved: (saved) => { again(saved); toast('NIK disimpan'); }
    }));
    number.append(value, edit);
    grid.append(number);

    const consent = state.owner === 'self' ? form.consentChoice(state) : null;
    if (!consent) return;
    const agreement = box('Cek ke BPJS');
    agreement.dataset.profileNik = 'consent';
    agreement.classList.add('nik-form');
    agreement.style.gridColumn = '1 / -1';
    consent.input.removeAttribute('id'); // the NIK form has its own box with that id
    // The window styles every span as a small heading.
    consent.label.querySelector('span').style.cssText = 'font-size:14px !important;font-weight:500 !important;line-height:1.45 !important;color:#15221d !important;text-transform:none !important;letter-spacing:0 !important;margin:0 !important';
    agreement.append(consent.label);
    grid.append(agreement);
    consent.input.addEventListener('change', async () => {
        const wanted = consent.input.checked;
        consent.input.disabled = true;
        try {
            again(await form.saveConsent(token, wanted));
            toast(wanted ? 'Persetujuan disimpan' : 'Persetujuan dicabut');
        } catch (error) {
            consent.input.checked = !wanted;
            consent.input.disabled = false;
            toast(error.message);
        }
    });
}

export async function mountProfileNik({ token, toast }) {
    const grid = document.querySelector('.shell-profile-grid');
    if (!grid || !token) return;
    try {
        const form = await nikForm();
        const state = await form.load(token);
        if (state && state.enabled && grid.isConnected) draw(grid, form, state, { token, toast });
    } catch (_error) { /* the rest of the window stays usable */ }
}
