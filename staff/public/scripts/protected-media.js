/**
 * USG photos and lab files need a staff login. An <img> or <a> cannot send the token,
 * so these helpers mark the element and this module fetches the file with the token.
 * Stock opname shelf photos (staff and doctor routes) are served the same way.
 */
const PROTECTED = /^\/api\/(?:(?:usg-photos|lab-results|patient-documents)\/file\/|(?:stock-opname|drug-audit\/opname)\/photos\/\d+\/file$)/;

// Same site only: the staff token must never go to another address.
function isProtected(url) {
    try {
        const parsed = new URL(String(url ?? ''), window.location.origin);
        return parsed.origin === window.location.origin && PROTECTED.test(parsed.pathname);
    } catch (_error) {
        return false;
    }
}

function attribute(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

export function imageAttributes(url) {
    return `${isProtected(url) ? 'data-protected-src' : 'src'}="${attribute(url)}"`;
}

export function linkAttributes(url) {
    return isProtected(url)
        ? `href="#" data-protected-href="${attribute(url)}"`
        : `href="${attribute(url)}" target="_blank" rel="noopener noreferrer"`;
}

export function showImage(image, url) {
    image.removeAttribute('src');
    delete image.dataset.protectedSrc;
    if (isProtected(url)) image.dataset.protectedSrc = url;
    else image.src = url;
}

async function fetchObjectUrl(url) {
    const token = window.getAuthToken?.() || window.getToken?.() || '';
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return URL.createObjectURL(await response.blob());
}

// For pages that redraw their thumbnails often (search, reopened lists): each fetched file is kept
// here and reused, so a redraw downloads nothing. Unlike the default images above, nothing is freed
// after it loads; the page frees an entry with forget(url) or all of them with clear().
export function createImageCache() {
    const entries = new Map();
    function fill(url, objectUrl) {
        document.querySelectorAll('img[data-cached-src]').forEach(image => {
            if (image.dataset.cachedSrc === url && image.getAttribute('src') !== objectUrl) image.src = objectUrl;
        });
    }
    function load(url) {
        if (entries.has(url)) return;
        const entry = { objectUrl: '' };
        entries.set(url, entry);
        fetchObjectUrl(url).then(objectUrl => {
            if (entries.get(url) !== entry) return URL.revokeObjectURL(objectUrl);
            entry.objectUrl = objectUrl;
            fill(url, objectUrl);
        }, error => {
            if (entries.get(url) === entry) entries.delete(url);
            console.warn('Foto tidak dapat dimuat:', error.message);
        });
    }
    return {
        imageAttributes(url) {
            if (!isProtected(url)) return imageAttributes(url);
            load(url);
            const entry = entries.get(url);
            const source = entry && entry.objectUrl ? ` src="${attribute(entry.objectUrl)}"` : '';
            return `data-cached-src="${attribute(url)}"${source}`;
        },
        forget(url) {
            const entry = entries.get(url);
            entries.delete(url);
            if (entry && entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
        },
        clear() {
            entries.forEach(entry => { if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl); });
            entries.clear();
        }
    };
}

async function loadImage(image) {
    const url = image.dataset.protectedSrc;
    if (!url || image.dataset.protectedLoaded === url) return;
    image.dataset.protectedLoaded = url;
    try {
        const objectUrl = await fetchObjectUrl(url);
        if (image.dataset.protectedSrc !== url) return URL.revokeObjectURL(objectUrl);
        const release = () => URL.revokeObjectURL(objectUrl);
        image.addEventListener('load', release, { once: true });
        image.addEventListener('error', release, { once: true });
        image.src = objectUrl;
    } catch (error) {
        if (image.dataset.protectedLoaded === url) delete image.dataset.protectedLoaded;
        console.warn('Foto tidak dapat dimuat:', error.message);
    }
}

async function openFile(url) {
    // Open the tab inside the click, otherwise the browser blocks it as a pop up.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
        const objectUrl = await fetchObjectUrl(url);
        if (tab) tab.location.replace(objectUrl);
        else window.location.assign(objectUrl);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10 * 60 * 1000);
    } catch (error) {
        tab?.close();
        window.showToast?.('error', 'File tidak dapat dibuka. Silakan coba lagi.');
        console.warn('File tidak dapat dibuka:', error.message);
    }
}

function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches('img[data-protected-src]')) loadImage(root);
    root.querySelectorAll('img[data-protected-src]').forEach(loadImage);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__protectedMediaReady) {
    window.__protectedMediaReady = true;
    new MutationObserver(changes => changes.forEach(change => {
        if (change.type === 'attributes') scan(change.target);
        else change.addedNodes.forEach(scan);
    })).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['data-protected-src']
    });
    scan(document.documentElement);
    document.addEventListener('click', event => {
        const link = event.target.closest?.('a[data-protected-href]');
        if (!link) return;
        event.preventDefault();
        openFile(link.dataset.protectedHref);
    });
}
