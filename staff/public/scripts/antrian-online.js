import { getIdToken, hasPermission } from './vps-auth-v2.js';
import { renderOnlineQueueControlsHtml, renderOnlineQueuePageHtml } from './live-queue-dashboard-utils.js';

let pageBound = false;
let socketBound = false;
let socketBindTimer = null;
const ONLINE_QUEUE_POLL_INTERVAL_MS = 30000;
const ONLINE_QUEUE_ERROR_BACKOFF_MS = 60000;
let queueInFlight = false;
let queueBackoffUntil = 0;
let previewMessage = null;
let lastSettings = {
    is_queue_visible: false,
    doctor_arrived: false
};

async function applyQueueWriteAccess(root) {
    const canWrite = await hasPermission('online_queue.write');
    root.querySelectorAll('#antrian-online-visibility-btn, #antrian-online-break-btn, #antrian-online-doctor-btn')
        .forEach(button => { button.hidden = !canWrite; });
    return canWrite;
}

function formatDateLabel(dateValue) {
    if (!dateValue) return 'Hari ini';
    const date = new Date(`${dateValue}T00:00:00+07:00`);
    if (Number.isNaN(date.getTime())) return String(dateValue);
    return DibyaDateTime.date(date, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Asia/Jakarta'
    });
}

function sendPreview(target, origin) {
    if (previewMessage) target.postMessage(previewMessage, origin);
}

// The frame asks when it is ready and when Refresh is pressed. Its address redirects to the
// portal domain, so answer the origin that asked, and only our own frame.
let previewOrigin = null;
function handlePreviewMessage(event) {
    const frame = document.getElementById('antrian-online-preview');
    if (!frame || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'staff-queue-preview:ready') {
        previewOrigin = event.origin;
        sendPreview(event.source, event.origin);
    } else if (event.data?.type === 'staff-queue-preview:refresh') {
        loadAntrianOnlineQueue(true);
    }
}

function setRootLoading() {
    const root = document.getElementById('antrian-online-root');
    if (!root) return;
    root.innerHTML = `
        <div class="card card-success card-outline">
            <div class="card-body text-center py-5 text-muted">
                <i class="fas fa-spinner fa-spin fa-2x mb-2"></i>
                <p class="mb-0">Memuat antrian online...</p>
            </div>
        </div>
    `;
}

function setRootError(message) {
    const root = document.getElementById('antrian-online-root');
    if (!root) return;
    root.innerHTML = `
        <div class="alert alert-danger">
            <i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(message || 'Gagal memuat antrian online.')}
        </div>
    `;
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function loadQueueSettings(signal) {
    try {
        const response = await fetch('/api/sunday-clinic/queue/settings?_t=' + Date.now(), {
            signal,
            headers: { 'Cache-Control': 'no-cache' }
        });
        const result = await response.json();
        if (result && result.success) {
            lastSettings = {
                is_queue_visible: Boolean(result.is_queue_visible),
                doctor_arrived: Boolean(result.doctor_arrived),
                is_on_break: Boolean(result.is_on_break),
                breaks: result.breaks || []
            };
        }
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.warn('[AntrianOnline] loadQueueSettings failed:', error);
    }
    return lastSettings;
}

async function loadAntrianOnlineQueue(forceRefresh = false, signal) {
    const page = document.getElementById('antrian-online-page');
    if (page && page.classList.contains('d-none')) {
        return;
    }
    if (!forceRefresh && document.visibilityState !== 'visible') return;
    if (!forceRefresh && Date.now() < queueBackoffUntil) return;
    if (queueInFlight) return;

    const root = document.getElementById('antrian-online-root');
    if (!root) return;

    if (!root.dataset.loaded) {
        setRootLoading();
    }

    const token = await getIdToken();
    if (!token) {
        setRootError('Sesi login tidak ditemukan. Silakan login ulang.');
        return;
    }

    queueInFlight = true;
    try {
        const [settings, response] = await Promise.all([
            loadQueueSettings(signal),
            fetch(`/api/sunday-clinic/queue/preview?_t=${Date.now()}`, {
                signal,
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Cache-Control': 'no-cache'
                }
            })
        ]);

        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
            if (response.status >= 500 || response.status === 429) {
                queueBackoffUntil = Date.now() + ONLINE_QUEUE_ERROR_BACKOFF_MS;
            }
            throw new Error(result.message || 'Gagal memuat antrian online.');
        }

        const queueItems = Array.isArray(result.data) ? result.data : [];
        queueBackoffUntil = 0;
        root.dataset.loaded = '1';
        const options = {
            dateLabel: formatDateLabel(result.date),
            updatedAt: new Date(),
            isQueueVisible: settings.is_queue_visible,
            doctorArrived: settings.doctor_arrived,
            isOnBreak: settings.is_on_break
        };
        previewMessage = { type: 'staff-queue-preview:data', settings, data: queueItems, date: result.date };
        const frame = document.getElementById('antrian-online-preview');
        if (frame) {
            document.getElementById('antrian-online-controls').innerHTML = renderOnlineQueueControlsHtml(options);
            if (previewOrigin) sendPreview(frame.contentWindow, previewOrigin);
        } else {
            previewOrigin = null;
            root.innerHTML = renderOnlineQueuePageHtml(options);
        }
        await applyQueueWriteAccess(root);
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.error('[AntrianOnline] loadAntrianOnlineQueue failed:', error);
        queueBackoffUntil = Date.now() + ONLINE_QUEUE_ERROR_BACKOFF_MS;
        setRootError(error.message || 'Gagal memuat antrian online.');
    } finally {
        queueInFlight = false;
    }
}

function bindPageActions() {
    if (pageBound) return;
    pageBound = true;
    window.addEventListener('queue:settings_changed', () => loadAntrianOnlineQueue(true));
    window.addEventListener('message', handlePreviewMessage);

    const page = document.getElementById('antrian-online-page');
    if (!page) return;

    page.addEventListener('click', async (event) => {
        const refreshButton = event.target.closest('#antrian-online-refresh-btn');
        if (refreshButton) {
            event.preventDefault();
            await loadAntrianOnlineQueue(true);
            return;
        }

        const visibilityButton = event.target.closest('#antrian-online-visibility-btn');
        if (visibilityButton) {
            event.preventDefault();
            if (!await hasPermission('online_queue.write')) return;
            if (typeof window.toggleStaffQueueVisibility === 'function') {
                await window.toggleStaffQueueVisibility();
            }
            await loadAntrianOnlineQueue(true);
            return;
        }

        const breakButton = event.target.closest('#antrian-online-break-btn');
        if (breakButton) {
            event.preventDefault();
            if (!await hasPermission('online_queue.write')) return;
            breakButton.disabled = true;
            try { await window.setQueueBreakStatus(!lastSettings.is_on_break); }
            finally { await loadAntrianOnlineQueue(true); breakButton.disabled = false; }
            return;
        }

        const doctorButton = event.target.closest('#antrian-online-doctor-btn');
        if (doctorButton) {
            event.preventDefault();
            if (!await hasPermission('online_queue.write')) return;
            if (typeof window.setDoctorArrivalStatus === 'function') {
                await window.setDoctorArrivalStatus(!lastSettings.doctor_arrived);
            }
            await loadAntrianOnlineQueue(true);
        }
    });
}

function setupRealtimeQueueUpdates() {
    const coordinator = window.staffPollingCoordinator;
    coordinator?.register('antrian-online-queue', {
        page: 'antrian-online',
        interval: ONLINE_QUEUE_POLL_INTERVAL_MS,
        backoff: ONLINE_QUEUE_ERROR_BACKOFF_MS,
        run: ({ signal }) => loadAntrianOnlineQueue(false, signal)
    });

    if (socketBound) return;

    const bindSocket = () => {
        const socket = window.socket || (window.__realtimeSyncState && window.__realtimeSyncState.socket);
        if (!socket || typeof socket.on !== 'function') {
            socketBindTimer = setTimeout(bindSocket, 1500);
            return;
        }

        socketBindTimer = null;
        socketBound = true;
        socket.on('queue:updated', () => coordinator?.trigger('antrian-online-queue'));
        socket.on('queue:settings_changed', () => coordinator?.trigger('antrian-online-queue'));
    };

    bindSocket();
}

export function initAntrianOnlinePage() {
    bindPageActions();
    setupRealtimeQueueUpdates();
}

export function deactivateAntrianOnlinePage() {
    if (socketBindTimer) {
        clearTimeout(socketBindTimer);
        socketBindTimer = null;
    }
}

document.addEventListener('page:changed', event => {
    if (event.detail?.page !== 'antrian-online') deactivateAntrianOnlinePage();
});

window.initAntrianOnlinePage = initAntrianOnlinePage;
window.refreshAntrianOnlineQueue = () => {
    if (window.staffPollingCoordinator?.trigger('antrian-online-queue')) return Promise.resolve();
    return loadAntrianOnlineQueue(true);
};
