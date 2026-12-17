const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');

test('normalizes duplicates and preserves meaningful differences', async () => {
  const app = createApp();
  const first = await request(app).post('/shorten').send({ url: 'https://EXAMPLE.com:443/a?x=1#part' }).expect(201);
  const duplicate = await request(app).post('/shorten').send({ url: 'https://example.com/a?x=1#part' }).expect(200);
  assert.equal(duplicate.body.code, first.body.code);
  const different = await request(app).post('/shorten').send({ url: 'https://example.com/a?x=2#part' }).expect(201);
  assert.notEqual(different.body.code, first.body.code);
  await request(app).get(`/${first.body.code}`).expect(302).expect('Location', 'https://example.com/a?x=1#part');
  await request(app).get('/unknown').expect(404);
});

test('rejects invalid input', async () => {
  const app = createApp();
  for (const url of ['ftp://example.com', '/relative', 'https://', 42]) {
    await request(app).post('/shorten').send({ url }).expect(400);
  }
  await request(app).post('/shorten').set('Content-Type', 'application/json').send('{').expect(400);
});

test('retries collisions and fails without corrupting existing mappings', async () => {
  const codes = ['AAAAAAAA', 'AAAAAAAA', 'BBBBBBBB'];
  const app = createApp(() => codes.shift() || 'AAAAAAAA');
  await request(app).post('/shorten').send({ url: 'https://a.example' }).expect(201);
  const second = await request(app).post('/shorten').send({ url: 'https://b.example' }).expect(201);
  assert.equal(second.body.code, 'BBBBBBBB');
  await request(app).post('/shorten').send({ url: 'https://c.example' }).expect(503);
  await request(app).get('/AAAAAAAA').expect(302).expect('Location', 'https://a.example/');
});
