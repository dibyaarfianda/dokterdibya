// In-memory stand-in for the queries of services/StaffInboxDevices.js.
const PUSH_COLUMNS = ['push_endpoint', 'push_endpoint_hash', 'push_p256dh', 'push_auth'];

function createDevicesDb(users) {
    const devices = [];
    const same = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b);
    const live = (row, at) => !row.revoked_at && row.expires_at > at;

    async function query(sql, params = []) {
        const text = sql.replace(/\s+/g, ' ').trim();
        if (text.includes('FROM users') && text.startsWith('SELECT')) {
            const column = text.includes('u.email = ?') ? 'email' : 'new_id';
            return [users.filter(row => row[column] === params[0]).map(row => ({ ...row }))];
        }
        if (text.startsWith('INSERT INTO staff_inbox_devices')) {
            const [staff_id, token_hash, label, remember, created_at, last_used_at, expires_at, userId, passwordHash] = params;
            if (!users.some(row => row.new_id === userId && row.password_hash === passwordHash)) return [{ affectedRows: 0, insertId: 0 }];
            const row = {
                id: devices.length + 1, staff_id, token_hash, label, remember, created_at, last_used_at, expires_at,
                revoked_at: null, push_enabled: 0, push_endpoint: null, push_endpoint_hash: null, push_p256dh: null, push_auth: null
            };
            devices.push(row);
            return [{ affectedRows: 1, insertId: row.id }];
        }
        if (text.startsWith('SELECT') && text.includes('WHERE token_hash = ?')) {
            return [devices.filter(row => same(row.token_hash, params[0]) && live(row, params[1])).map(row => ({ ...row }))];
        }
        if (text.startsWith('SELECT') && text.includes('WHERE staff_id = ?')) {
            const columns = /^SELECT (.+?) FROM/.exec(text)[1].split(',').map(name => name.trim());
            return [devices.filter(row => row.staff_id === params[0] && live(row, params[1]))
                .map(row => Object.fromEntries(columns.map(name => [name, row[name]])))];
        }
        if (text.startsWith('UPDATE staff_inbox_devices SET last_used_at')) {
            const [last_used_at, expires_at, id] = params;
            const row = devices.find(item => item.id === id && !item.revoked_at);
            if (!row) return [{ affectedRows: 0 }];
            row.last_used_at = last_used_at;
            if (text.includes('expires_at = IF(remember = 1, ?, expires_at)') && row.remember) row.expires_at = expires_at;
            return [{ affectedRows: 1 }];
        }
        if (text.startsWith('UPDATE staff_inbox_devices SET revoked_at = ?')) {
            const [at, ...keys] = params;
            const where = text.slice(text.indexOf('WHERE'));
            const matches = devices.filter(row => {
                if (where.includes('revoked_at IS NULL') && row.revoked_at) return false;
                if (where.includes('token_hash = ?')) return same(row.token_hash, keys[0]);
                if (where.includes('AND id = ?')) return row.staff_id === keys[0] && row.id === Number(keys[1]);
                return row.staff_id === keys[0];
            });
            matches.forEach(row => {
                row.revoked_at = at;
                if (text.includes('push_enabled = 0')) row.push_enabled = 0;
                PUSH_COLUMNS.forEach(name => { if (text.includes(`${name} = NULL`)) row[name] = null; });
            });
            return [{ affectedRows: matches.length }];
        }
        throw new Error(`Unexpected query: ${text}`);
    }

    return { devices, query: jest.fn(query) };
}

module.exports = { createDevicesDb, PUSH_COLUMNS };
