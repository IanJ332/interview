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

test('rejects invalid generated codes and succeeds on the final attempt', async () => {
  const invalid = ['', 'short', 'ABCDEFGHI', 'abcd-123', 'éABCDEFG', null, 12345678, 'AAAAAAAA\n', 'bad/code'];
  let calls = 0;
  const app = createApp(() => { calls++; return invalid.shift() ?? (calls === 10 ? 'Valid123' : null); });
  const response = await request(app).post('/shorten').send({ url: 'http://EXAMPLE.com:80' }).expect(201);
  assert.equal(calls, 10);
  assert.equal(response.body.code, 'Valid123');
  const duplicate = await request(app).post('/shorten').send({ url: 'http://example.com/' }).expect(200);
  assert.equal(duplicate.body.code, 'Valid123');
  assert.equal(calls, 10);
});

test('exhaustion leaves both mappings consistent and allows a later retry', async () => {
  let calls = 0;
  const app = createApp(() => {
    calls++;
    if (calls <= 11) return 'AAAAAAAA';
    return 'BBBBBBBB';
  });
  await request(app).post('/shorten').send({ url: 'https://a.example' }).expect(201);
  await request(app).post('/shorten').send({ url: 'https://b.example' }).expect(503);
  assert.equal(calls, 11);
  await request(app).post('/shorten').send({ url: 'https://a.example/' }).expect(200, { code: 'AAAAAAAA' });
  await request(app).get('/AAAAAAAA').expect(302).expect('Location', 'https://a.example/');
  await request(app).get('/BBBBBBBB').expect(404);
  await request(app).post('/shorten').send({ url: 'https://b.example' }).expect(201, { code: 'BBBBBBBB' });
  await request(app).get('/BBBBBBBB').expect(302).expect('Location', 'https://b.example/');
});

test('body parser failures return JSON', async () => {
  const app = createApp();
  await request(app).post('/shorten').set('Content-Type', 'application/json').send('{').expect(400).expect('Content-Type', /json/);
  await request(app).post('/shorten').send({ url: 'https://example.com/' + 'a'.repeat(103000) }).expect(413).expect('Content-Type', /json/);
  await request(app).post('/shorten').set('Content-Type', 'application/json; charset=iso-8859-1').send('{}').expect(415).expect('Content-Type', /json/);
  await request(app).post('/shorten').set('Content-Type', 'application/json').set('Content-Encoding', 'unsupported').send('{}').expect(415).expect('Content-Type', /json/);
  await request(app).post('/shorten').send({}).expect(400).expect('Content-Type', /json/);
});
