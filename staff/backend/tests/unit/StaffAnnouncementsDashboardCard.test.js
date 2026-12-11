const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
async function loadModule() {
    const src = read('staff', 'public', 'scripts', 'shell', 'staff-announcements-card.js')
        .replace("import { staffApiRequest } from '../staff-api.js';", 'const staffApiRequest = async () => ({ data: [] });')
        .replace(/^export /gm, '');
    const window = { DibyaDateTime: require(path.join(root, 'staff', 'public', 'scripts', 'date-time-format.js')) };
    // eslint-disable-next-line no-new-func
    return new Function('window', `${src}\nreturn { renderStaffAnnouncementItems, formatAnnouncementDate };`)(window);
}

describe('Dashboard card Pengumuman Staff', () => {
    test('renders title, priority, WIB date, sender and full message, escaped', async () => {
        const { renderStaffAnnouncementItems } = await loadModule();
        const html = renderStaffAnnouncementItems([{
            id: 5,
            title: 'Perubahan <Alur> Kasir',
            message: '- baris satu\n- "baris" dua',
            priority: 'important',
            created_by_name: 'dr. Dibya',
            created_at: '2026-12-11T10:23:15.000Z'
        }]);
        expect(html).toContain('Perubahan &lt;Alur&gt; Kasir');
        expect(html).toContain('Penting');
        expect(html).toContain('11-12-2026 17:23 WIB');
        expect(html).toContain('dari dr. Dibya');
        expect(html).toContain('- baris satu\n- &quot;baris&quot; dua');
        expect(html).toContain('white-space: pre-wrap');
    });

    test('shows only the newest announcement by date, even when an older one is urgent', async () => {
        const { renderStaffAnnouncementItems } = await loadModule();
        const html = renderStaffAnnouncementItems([
            { id: 1, title: 'Lama urgent', message: 'm', priority: 'urgent', created_at: '2026-12-01T01:00:00.000Z' },
            { id: 3, title: 'Terbaru', message: 'm', priority: 'normal', created_at: '2026-12-11T10:23:15.000Z' },
            { id: 2, title: 'Tengah', message: 'm', priority: 'important', created_at: '2026-12-05T01:00:00.000Z' }
        ]);
        expect((html.match(/data-announcement-id=/g) || []).length).toBe(1);
        expect(html).toContain('data-announcement-id="3"');
        expect(html).not.toContain('Urgent');
        expect(html).not.toContain('Penting');
    });

    test('is wired from the shell and cached, never added to index-adminlte.html', () => {
        const src = read('staff', 'public', 'scripts', 'shell', 'staff-announcements-card.js');
        expect(src).toContain("staffApiRequest('/api/staff-announcements')");
        expect(src).toContain("'staff-announcement:new'");
        expect(src).toContain("getElementById('dashboard-page')");
        expect(read('staff', 'public', 'scripts', 'shell', 'bootstrap.js')).toContain("import('./staff-announcements-card.js')");
        expect(read('staff', 'public', 'sw.js')).toContain("'/staff/public/scripts/shell/staff-announcements-card.js'");
        expect(read('staff', 'public', 'index-adminlte.html')).not.toContain('dashboard-staff-announcements');
    });
});
