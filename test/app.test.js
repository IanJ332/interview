const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

function testApp(t, generator) {
  const directory = mkdtempSync(join(tmpdir(), 'shortener-'));
  const app = createApp(generator, join(directory, 'test.sqlite'));
  t.after(() => { app.close(); rmSync(directory, { recursive: true, force: true }); });
  return app;
}

test('normalizes duplicates and preserves meaningful differences', async (t) => {
  const app = testApp(t);
  const first = await request(app).post('/shorten').send({ url: 'https://EXAMPLE.com:443/a?x=1#part' }).expect(201);
  const duplicate = await request(app).post('/shorten').send({ url: 'https://example.com/a?x=1#part' }).expect(200);
  assert.equal(duplicate.body.code, first.body.code);
  const different = await request(app).post('/shorten').send({ url: 'https://example.com/a?x=2#part' }).expect(201);
  assert.notEqual(different.body.code, first.body.code);
  await request(app).get(`/${first.body.code}`).expect(302).expect('Location', 'https://example.com/a?x=1#part');
  await request(app).get('/unknown').expect(404);
});

test('rejects invalid input', async (t) => {
  const app = testApp(t);
  for (const url of ['ftp://example.com', '/relative', 'https://', 42]) {
    await request(app).post('/shorten').send({ url }).expect(400);
  }
  await request(app).post('/shorten').set('Content-Type', 'application/json').send('{').expect(400);
});

test('retries collisions and fails without corrupting existing mappings', async (t) => {
  const codes = ['AAAAAAAA', 'AAAAAAAA', 'BBBBBBBB'];
  const app = testApp(t, () => codes.shift() || 'AAAAAAAA');
  await request(app).post('/shorten').send({ url: 'https://a.example' }).expect(201);
  const second = await request(app).post('/shorten').send({ url: 'https://b.example' }).expect(201);
  assert.equal(second.body.code, 'BBBBBBBB');
  await request(app).post('/shorten').send({ url: 'https://c.example' }).expect(503);
  await request(app).get('/AAAAAAAA').expect(302).expect('Location', 'https://a.example/');
});

test('rejects invalid generated codes and succeeds on the final attempt', async (t) => {
  const invalid = ['', 'short', 'ABCDEFGHI', 'abcd-123', 'éABCDEFG', null, 12345678, 'AAAAAAAA\n', 'bad/code'];
  let calls = 0;
  const app = testApp(t, () => { calls++; return invalid.shift() ?? (calls === 10 ? 'Valid123' : null); });
  const response = await request(app).post('/shorten').send({ url: 'http://EXAMPLE.com:80' }).expect(201);
  assert.equal(calls, 10);
  assert.equal(response.body.code, 'Valid123');
  const duplicate = await request(app).post('/shorten').send({ url: 'http://example.com/' }).expect(200);
  assert.equal(duplicate.body.code, 'Valid123');
  assert.equal(calls, 10);
});

test('exhaustion leaves both mappings consistent and allows a later retry', async (t) => {
  let calls = 0;
  const app = testApp(t, () => {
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

test('body parser failures return JSON', async (t) => {
  const app = testApp(t);
  await request(app).post('/shorten').set('Content-Type', 'application/json').send('{').expect(400).expect('Content-Type', /json/);
  await request(app).post('/shorten').send({ url: 'https://example.com/' + 'a'.repeat(103000) }).expect(413).expect('Content-Type', /json/);
  await request(app).post('/shorten').set('Content-Type', 'application/json; charset=iso-8859-1').send('{}').expect(415).expect('Content-Type', /json/);
  await request(app).post('/shorten').set('Content-Type', 'application/json').set('Content-Encoding', 'unsupported').send('{}').expect(415).expect('Content-Type', /json/);
  await request(app).post('/shorten').send({}).expect(400).expect('Content-Type', /json/);
});


test('persists links across connections', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'shortener-'));
  const path = join(directory, 'test.sqlite');
  const first = createApp(undefined, path);
  const result = await request(first).post('/shorten').send({ url: 'https://example.com' }).expect(201);
  first.close();
  const second = createApp(undefined, path);
  t.after(() => { second.close(); rmSync(directory, { recursive: true, force: true }); });
  await request(second).get(`/${result.body.code}`).expect(302).expect('Location', 'https://example.com/');
  await request(second).post('/shorten').send({ url: 'https://example.com/' }).expect(200, { code: result.body.code });
});

test('concurrent connections reuse a single mapping', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'shortener-'));
  const path = join(directory, 'test.sqlite');
  const initial = createApp(undefined, path);
  initial.close();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workerCode = `
    const { parentPort, workerData } = require('node:worker_threads');
    const request = require(workerData.supertest);
    const { createApp } = require(workerData.app);
    const app = createApp(undefined, workerData.path);
    parentPort.once('message', async () => {
      try {
        const result = await request(app).post('/shorten').send({ url: 'https://example.com' });
        parentPort.postMessage({ status: result.status, code: result.body.code });
      } catch (error) { parentPort.postMessage({ error: error.message }); }
      finally { app.close(); }
    });
    parentPort.postMessage('ready');
  `;
  const workers = [1, 2].map(() => new Worker(workerCode, { eval: true, workerData: { path, app: require.resolve('../src/app'), supertest: require.resolve('supertest') } }));
  const results = workers.map(worker => new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.once('message', () => worker.once('message', resolve));
  }));
  await new Promise((resolve, reject) => {
    let ready = 0;
    for (const worker of workers) {
      worker.on('error', reject);
      worker.once('message', () => { if (++ready === workers.length) { workers.forEach(w => w.postMessage('go')); resolve(); } });
    }
  });
  const responses = await Promise.all(results);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  assert.equal(responses[0].code, responses[1].code);
});


test('lock contention returns JSON for both endpoints and preserves data', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'shortener-lock-'));
  const path = join(directory, 'test.sqlite');
  const app = createApp(undefined, path);
  const blocker = new DatabaseSync(path);
  t.after(() => {
    blocker.close();
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const created = await request(app).post('/shorten').send({ url: 'https://example.com' }).expect(201);
  blocker.exec('BEGIN EXCLUSIVE');
  try {
    await request(app).post('/shorten').send({ url: 'https://new.example' })
      .expect('Content-Type', /json/).expect(503, { error: 'Database busy' });
    await request(app).get(`/${created.body.code}`)
      .expect('Content-Type', /json/).expect(503, { error: 'Database busy' });
  } finally {
    blocker.exec('ROLLBACK');
  }
  await request(app).get(`/${created.body.code}`).expect(302).expect('Location', 'https://example.com/');
  await request(app).post('/shorten').send({ url: 'https://example.com/' }).expect(200, { code: created.body.code });
  await request(app).post('/shorten').send({ url: 'https://new.example' }).expect(201);
});
