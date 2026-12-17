const express = require('express');
const { randomInt } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const maxAttempts = 10;

function randomCode() {
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

function createApp(generateCode = randomCode, databasePath = ':memory:') {
  const app = express();
  const db = new DatabaseSync(databasePath, { timeout: 1000 });
  db.exec('CREATE TABLE IF NOT EXISTS links (normalized_url TEXT NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE)');
  const findUrl = db.prepare('SELECT code FROM links WHERE normalized_url = ?');
  const findCode = db.prepare('SELECT normalized_url FROM links WHERE code = ?');
  const insert = db.prepare('INSERT INTO links (normalized_url, code) VALUES (?, ?) ON CONFLICT(normalized_url) DO NOTHING ON CONFLICT(code) DO NOTHING');
  app.close = () => db.close();
  app.use(express.json());

  app.post('/shorten', (req, res) => {
    if (typeof req.body?.url !== 'string') {
      return res.status(400).json({ error: 'A valid HTTP or HTTPS URL is required' });
    }
    let url;
    try {
      url = new URL(req.body.url);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error('Invalid URL');
    } catch {
      return res.status(400).json({ error: 'A valid HTTP or HTTPS URL is required' });
    }
    const normalized = url.href;
    try {
      const existing = findUrl.get(normalized);
      if (existing) return res.status(200).json({ code: existing.code });

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const code = generateCode();
        if (typeof code !== 'string' || !/^[A-Za-z0-9]{8}$/.test(code)) continue;
        const result = insert.run(normalized, code);
        if (result.changes === 1) return res.status(201).json({ code });
        const winner = findUrl.get(normalized);
        if (winner) return res.status(200).json({ code: winner.code });
      }
    } catch (error) {
      if ((error.errcode & 0xff) === 5 || (error.errcode & 0xff) === 6) {
        return res.status(503).json({ error: 'Database busy' });
      }
      throw error;
    }
    return res.status(503).json({ error: 'Could not generate a unique code' });
  });

  app.get('/:code', (req, res) => {
    const link = findCode.get(req.params.code);
    if (!link) return res.status(404).json({ error: 'Code not found' });
    return res.redirect(302, link.normalized_url);
  });

  app.use((err, req, res, next) => {
    const parserErrors = {
      'entity.parse.failed': [400, 'Invalid JSON'],
      'entity.too.large': [413, 'Request body too large'],
      'encoding.unsupported': [415, 'Unsupported content encoding'],
      'charset.unsupported': [415, 'Unsupported charset'],
      'request.aborted': [400, 'Request aborted'],
      'request.size.invalid': [400, 'Invalid request size'],
      'entity.verify.failed': [403, 'Request body verification failed'],
      'stream.encoding.set': [500, 'Request body could not be read'],
      'stream.not.readable': [500, 'Request body could not be read'],
    };
    if (Object.hasOwn(parserErrors, err.type)) {
      const [status, message] = parserErrors[err.type];
      return res.status(status).json({ error: message });
    }
    return next(err);
  });
  return app;
}

module.exports = { createApp };
