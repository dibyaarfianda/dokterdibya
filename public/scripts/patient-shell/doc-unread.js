// Unread document counts for the patient portal (documents never opened by the patient).
// One source for the red count on the bottom-nav "Dokumen" button and for the per-item counts
// inside the Dokumen sheet (Album USG / Hasil Lab / Resume Medis). Used by patient-menu-shell.js
// (static import) and patient-tool-shell.js (dynamic import); a sheet that renders before the
// counts arrive is repainted when they do.
export const DOC_HREF_KEYS = Object.freeze({
    '/album-usg.html': 'usg',
    '/hasil-lab.html': 'lab',
    '/dokumen-medis.html': 'resume_medis'
});

const COUNT_STYLE = 'margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:9px;'
    + 'background:#dc2626;color:#fff;font-size:10px;font-weight:800;font-style:normal;'
    + 'display:inline-grid;place-items:center;line-height:1;';

let counts = null;

function label(n) {
    return n > 99 ? '99+' : String(n);
}

export function docCountForHref(href, source = counts) {
    if (!source || !href) return 0;
    let path = String(href);
    try { path = new URL(path, 'https://x.invalid').pathname; } catch (error) {}
    const key = DOC_HREF_KEYS[path];
    return key ? Math.max(0, Number(source[key]) || 0) : 0;
}

export function paintSheetCounts(root) {
    const scope = root || document.getElementById('sheet-menu');
    if (!scope) return;
    scope.querySelectorAll('.sheet-item').forEach((item) => {
        item.querySelector('.sheet-doc-count')?.remove();
        const n = docCountForHref(item.getAttribute('href'));
        if (n <= 0) return;
        const badge = document.createElement('em');
        badge.className = 'sheet-doc-count';
        badge.setAttribute('style', COUNT_STYLE);
        badge.setAttribute('aria-label', n + ' dokumen baru');
        badge.textContent = label(n);
        item.appendChild(badge);
    });
}

export function paintNavBadge() {
    const badge = document.getElementById('doc-nav-badge');
    if (!badge) return;
    const total = counts ? Math.max(0, Number(counts.total) || 0) : 0;
    badge.textContent = label(total);
    badge.style.display = total > 0 ? 'grid' : 'none';
}

export async function loadDocUnread(token) {
    if (!token) return null;
    try {
        const response = await fetch('/api/patient-documents/unread-counts?_t=' + Date.now(), {
            headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' },
            cache: 'no-store'
        });
        const data = await response.json();
        counts = data && data.success && data.counts ? data.counts : null;
    } catch (error) {
        counts = null;
    }
    paintNavBadge();
    paintSheetCounts();
    return counts;
}

window.PatientDocUnread = Object.freeze({ load: loadDocUnread, paintSheetCounts, paintNavBadge, docCountForHref });
