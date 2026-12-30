'use strict';

jest.mock('../../db', () => ({
    query: jest.fn()
}));

const db = require('../../db');
const {
    MIGRATION_NAME,
    OPERATIONAL_SCHEMA_SCOPES,
    collectMissing,
    validateOperationalSchemaScope,
    validateAllOperationalSchemas,
    resetOperationalSchemaValidationForTests
} = require('../../services/OperationalSchemaValidator');

function rowsFor(requirements) {
    return Object.entries(requirements).flatMap(([tableName, columns]) =>
        columns.map((columnName) => ({ TABLE_NAME: tableName, COLUMN_NAME: columnName }))
    );
}

describe('OperationalSchemaValidator', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        resetOperationalSchemaValidationForTests();
    });

    test('collectMissing reports exact table and column paths', () => {
        const missing = collectMissing(
            { example_table: ['id', 'required_value'] },
            [{ TABLE_NAME: 'example_table', COLUMN_NAME: 'id' }]
        );

        expect(missing).toEqual(['example_table.required_value']);
    });

    test('scope validation is cached after the first schema query', async () => {
        const requirements = OPERATIONAL_SCHEMA_SCOPES.contractionTimer;
        db.query.mockResolvedValue([rowsFor(requirements)]);

        await expect(validateOperationalSchemaScope('contractionTimer')).resolves.toBe(true);
        await expect(validateOperationalSchemaScope('contractionTimer')).resolves.toBe(true);

        expect(db.query).toHaveBeenCalledTimes(1);
    });

    test('missing schema fails explicitly with the migration name', async () => {
        db.query.mockResolvedValue([[]]);

        await expect(validateOperationalSchemaScope('docboard')).rejects.toMatchObject({
            code: 'OPERATIONAL_SCHEMA_MISSING',
            statusCode: 503,
            scope: 'docboard'
        });
        await expect(validateOperationalSchemaScope('docboard')).rejects.toThrow(MIGRATION_NAME);
    });

    describe('a missing client_message_id', () => {
        const migration = '20261231_staff_inbox_app.sql';
        const without = columns => rowsFor(OPERATIONAL_SCHEMA_SCOPES.communityChat).filter((row) =>
            !(row.TABLE_NAME === 'community_chat_messages' && columns.includes(row.COLUMN_NAME)));

        test('names its own migration only', async () => {
            db.query.mockResolvedValue([without(['client_message_id'])]);
            const error = await validateOperationalSchemaScope('communityChat').catch((reason) => reason);
            expect(error.missing).toEqual(['community_chat_messages.client_message_id']);
            expect(error.message).toContain(`Run migration ${migration}.`);
        });

        test('names both migrations when older columns are missing too', async () => {
            db.query.mockResolvedValue([without(['client_message_id', 'mentions_json'])]);
            await expect(validateOperationalSchemaScope('communityChat')).rejects
                .toThrow(`Run migration ${MIGRATION_NAME}, ${migration}.`);
        });

        test('is named by the global check', async () => {
            const all = Object.entries(OPERATIONAL_SCHEMA_SCOPES).filter(([name]) => name !== 'communityChat')
                .flatMap(([, scope]) => rowsFor(scope));
            db.query.mockResolvedValue([[...all, ...without(['client_message_id'])]]);
            await expect(validateAllOperationalSchemas()).rejects.toThrow(`Run migration ${migration}.`);
        });
    });

    test('global validation checks all scopes in one query', async () => {
        const requirements = Object.values(OPERATIONAL_SCHEMA_SCOPES).reduce((merged, scope) => {
            for (const [tableName, columns] of Object.entries(scope)) {
                merged[tableName] = Array.from(new Set([...(merged[tableName] || []), ...columns]));
            }
            return merged;
        }, {});
        db.query.mockResolvedValue([rowsFor(requirements)]);

        await expect(validateAllOperationalSchemas()).resolves.toBe(true);
        await expect(validateOperationalSchemaScope('supportChat')).resolves.toBe(true);
        expect(db.query).toHaveBeenCalledTimes(1);
    });
});
