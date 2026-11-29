jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyToken: (_req, _res, next) => next() }));

const express = require('express');
const request = require('supertest');
const db = require('../../db');

const app = express();
app.use(require('../../routes/chat'));

beforeEach(() => {
    db.query.mockReset();
    db.query.mockResolvedValue([[{ id: 3 }, { id: 2 }]]);
});

test('returns the newest messages oldest-first and never from a cache', async () => {
    const response = await request(app).get('/api/chat/messages');
    const [sql, params] = db.query.mock.calls[0];
    expect(response.body.data.map(item => item.id)).toEqual([2, 3]);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(sql).toContain('ORDER BY cm.id DESC');
    expect(sql).not.toContain('cm.id < ?');
    expect(params).toEqual([100]);
});

test('before_id returns only messages older than that id', async () => {
    await request(app).get('/api/chat/messages?before_id=51&limit=100');
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('WHERE cm.id < ?');
    expect(params).toEqual([51, 100]);
});

test.each([['-5', 100], ['abc', 100], ['0', 100], ['999999', 200]])('limit %s becomes %s', async (limit, expected) => {
    await request(app).get(`/api/chat/messages?limit=${limit}`);
    expect(db.query.mock.calls[0][1]).toEqual([expected]);
});

test.each(['abc', '-1', '0'])('invalid before_id %s is rejected', async value => {
    const response = await request(app).get(`/api/chat/messages?before_id=${value}`);
    expect(response.status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
});
