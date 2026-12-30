const bcrypt = require('bcryptjs');
const { setStaffPassword } = require('../../scripts/set-staff-password');

const run = async (typed, user = { new_id: 'S1', name: 'Sari Contoh' }) => {
    const updates = [];
    const printed = [];
    const answers = [...typed];
    const devices = { revokeAllAfterPasswordChange: jest.fn() };
    const db = { query: jest.fn(async (sql, values) => {
        if (sql.startsWith('SELECT')) return [user ? [user] : []];
        updates.push(values);
        return [{ affectedRows: 1 }];
    }) };
    const done = await setStaffPassword({ db, bcrypt, devices, askHidden: async () => answers.shift(), print: line => printed.push(line) }, 'S1');
    return { done, updates, printed: printed.join('\n'), devices };
};

describe('set-staff-password', () => {
    test('saves only a hash, signs the phones out and never prints the password', async () => {
        const result = await run(['kata-uji-satu', 'kata-uji-satu']);
        expect(result.done).toBe(true);
        expect(result.updates).toHaveLength(1);
        expect(await bcrypt.compare('kata-uji-satu', result.updates[0][0])).toBe(true);
        expect(result.updates[0][1]).toBe('S1');
        expect(result.devices.revokeAllAfterPasswordChange).toHaveBeenCalledWith('S1');
        expect(result.printed).not.toContain('kata-uji-satu');
    });

    test.each([
        ['two different entries', ['kata-uji-satu', 'kata-uji-dua'], undefined],
        ['a short password', ['abc', 'abc'], undefined],
        ['an unknown or inactive account', ['kata-uji-satu', 'kata-uji-satu'], null]
    ])('%s: nothing changes', async (_name, typed, user) => {
        const result = await run(typed, user);
        expect(result.done).toBe(false);
        expect(result.updates).toEqual([]);
        expect(result.devices.revokeAllAfterPasswordChange).not.toHaveBeenCalled();
    });
});
