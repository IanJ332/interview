const express = require('express');
const { randomInt } = require('node:crypto');

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const maxAttempts = 10;

function randomCode() {
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

function createApp(generateCode = randomCode) {
  const app = express();
  const urlToCode = new Map();
  const codeToUrl = new Map();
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
    const existing = urlToCode.get(normalized);
    if (existing) return res.status(200).json({ code: existing });

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = generateCode();
      if (!codeToUrl.has(code)) {
        urlToCode.set(normalized, code);
        codeToUrl.set(code, normalized);
        return res.status(201).json({ code });
      }
    }
    return res.status(503).json({ error: 'Could not generate a unique code' });
  });

  app.get('/:code', (req, res) => {
    const url = codeToUrl.get(req.params.code);
    if (!url) return res.status(404).json({ error: 'Code not found' });
    return res.redirect(302, url);
  });

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    return next(err);
  });
  return app;
}

module.exports = { createApp };
