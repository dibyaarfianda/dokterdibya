'use strict';

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { normalizeAdditionalBillingItems } = require('../../services/sunday-clinic/shared');

function connectionWith(rowsByCode) {
    return {
        query: jest.fn(async (sql, params) => {
            if (/FROM tindakan/.test(sql)) {
                const row = rowsByCode[params[0]];
                return [row ? [row] : []];
            }
            return [[]];
        })
    };
}

describe('additional billing surat/buku add-ons use the tindakan price', () => {
    test('name and price come from the active ADMINISTRATIF tindakan row', async () => {
        const connection = connectionWith({
            S02: { id: 2, code: 'S02', name: 'Surat Keterangan SpOG', price: '100000.00' }
        });
        const [item] = await normalizeAdditionalBillingItems(connection, [
            { item_type: 'admin', item_code: 's02', item_name: 'Nama lama', price: 20000, quantity: 2 }
        ]);
        expect(item).toMatchObject({
            item_type: 'admin', item_code: 'S02', item_name: 'Surat Keterangan SpOG',
            price: 100000, total: 200000, quantity: 2
        });
        expect(item.item_data.tindakanId).toBe(2);
        const [sql, params] = connection.query.mock.calls[0];
        expect(sql).toMatch(/is_active = 1/);
        expect(sql).toMatch(/'ADMINISTRATIF'/);
        expect(params).toEqual(['S02']);
    });

    test('inactive or unknown codes are refused', async () => {
        await expect(normalizeAdditionalBillingItems(connectionWith({}), [
            { item_type: 'admin', item_code: 'S04', quantity: 1 }
        ])).rejects.toThrow('Item surat atau buku tidak tersedia');
    });

    test('the admin fee S01 is never an add-on', async () => {
        const connection = connectionWith({ S01: { id: 1, code: 'S01', name: 'Biaya Admin', price: 15000 } });
        await expect(normalizeAdditionalBillingItems(connection, [
            { item_type: 'admin', item_code: 'S01', quantity: 1 }
        ])).rejects.toThrow('Item surat atau buku tidak tersedia');
        expect(connection.query).not.toHaveBeenCalled();
    });
});
