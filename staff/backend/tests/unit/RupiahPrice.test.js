const { parseWholeRupiah, oddPriceComparator, loadPriceComparators } = require('../../utils/rupiah-price');

test.each([5648, 1, 99999999])('accepts %p', (v) => expect(parseWholeRupiah(v)).toBe(v));

test.each([['5648'], [5647.9], [5.65], [0], [-1], [100000000], [null], [undefined], [NaN]])('rejects %p', (v) => {
    expect(() => parseWholeRupiah(v)).toThrow('Harga harus rupiah bulat tanpa koma.');
    try {
        parseWholeRupiah(v);
    } catch (e) {
        expect(e.statusCode).toBe(400);
        expect(e.code).toBe('PRICE_NOT_WHOLE_RUPIAH');
    }
});

test('odd price against last purchase and base price', () => {
    const refs = [{ label: 'pembelian terakhir', cost: 5647.9 }, { label: 'harga dasar', cost: 5925 }];
    expect(oddPriceComparator(6, refs)).toEqual({ label: 'pembelian terakhir', cost: 5647.9, direction: 'di bawah' });
    expect(oddPriceComparator(56480, refs).direction).toBe('di atas');
    expect(oddPriceComparator(5648, refs)).toBeNull();
    expect(oddPriceComparator(1200, refs)).toBeNull();       // within 5x of both 5647.9 and 5925
    expect(oddPriceComparator(1150, refs)).toEqual({ label: 'harga dasar', cost: 5925, direction: 'di bawah' });
    expect(oddPriceComparator(5648, [])).toBeNull();
    expect(oddPriceComparator(5648, [{ label: 'harga dasar', cost: 0 }])).toBeNull();
});

test('exactly 5x above or below is not odd', () => {
    const refs = [{ label: 'harga dasar', cost: 1000 }];
    expect(oddPriceComparator(5000, refs)).toBeNull();
    expect(oddPriceComparator(200, refs)).toBeNull();
    expect(oddPriceComparator(5001, refs).direction).toBe('di atas');
    expect(oddPriceComparator(199, refs).direction).toBe('di bawah');
});

test('exact 5x of a fractional old price is not odd', () => {
    const refs = [{ label: 'pembelian terakhir', cost: 5647.2 }];
    expect(oddPriceComparator(28236, refs)).toBeNull();
    expect(oddPriceComparator(28237, refs)).toEqual({ label: 'pembelian terakhir', cost: 5647.2, direction: 'di atas' });
});

describe('loadPriceComparators', () => {
    function fakeDb(batchRows, obatRows) {
        const calls = [];
        return {
            calls,
            query: async (sql, params) => {
                calls.push([sql, params]);
                return [/FROM obat_batches/.test(sql) ? batchRows : obatRows];
            }
        };
    }

    test('returns last purchase then base price as numbers', async () => {
        const db = fakeDb([{ cost_price: '5647.90' }], [{ default_cost_price: '5925.00' }]);
        expect(await loadPriceComparators(db, 3)).toEqual([
            { label: 'pembelian terakhir', cost: 5647.9 },
            { label: 'harga dasar', cost: 5925 }
        ]);
        const [batchSql, batchParams] = db.calls.find(([s]) => /FROM obat_batches/.test(s));
        expect(batchSql).toMatch(/obat_id = \?/);
        expect(batchSql).toMatch(/cost_price > 0/);
        expect(batchSql).toMatch(/ORDER BY purchase_date DESC, id DESC\s+LIMIT 1/);
        expect(batchSql).not.toMatch(/id <> \?/);
        expect(batchParams).toEqual([3]);
        expect(db.calls.find(([s]) => /FROM obat WHERE/.test(s))[1]).toEqual([3]);
    });

    test('excludes the given batch', async () => {
        const db = fakeDb([], []);
        await loadPriceComparators(db, 3, 41);
        const [batchSql, batchParams] = db.calls.find(([s]) => /FROM obat_batches/.test(s));
        expect(batchSql).toMatch(/id <> \?/);
        expect(batchParams).toEqual([3, 41]);
    });

    test.each([[null], ['0.00']])('no other batch and base price %p gives nothing', async (base) => {
        expect(await loadPriceComparators(fakeDb([], [{ default_cost_price: base }]), 3)).toEqual([]);
    });

    test('unknown obat gives nothing', async () => {
        expect(await loadPriceComparators(fakeDb([], []), 999)).toEqual([]);
    });
});
