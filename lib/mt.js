'use strict';
/* Machine translation over the internet, English to Arabic.
   Two providers, each needing an API key you enter in Settings:
     google — Google Cloud Translation v2
     deepl  — DeepL (free or pro key)
   Part numbers and model codes are marked do-not-translate before sending and
   checked on the way back; if any came back mangled the call is reported as
   failed so the caller can fall back to the offline dictionary. */
const https = require('https');

const PROVIDERS = {
  google: { label: 'Google Cloud Translation', host: 'translation.googleapis.com' },
  deepl: { label: 'DeepL', host: 'api-free.deepl.com' },
};

/* ---------- protecting part numbers and model codes ---------- */
// SG550-52MP, 4500-X, 2CD2T83G2-4I, 8TB, PoE+, SATA, NIC …
const CODE = /\b(?=[A-Za-z0-9]*\d)[A-Za-z0-9][A-Za-z0-9+\-/.]{2,}\b|\b[A-Z]{2,}\b/g;

function mask(text) {
  const tokens = [];
  const html = esc(text).replace(CODE, (m) => {
    tokens.push(m);
    return '<span translate="no">' + m + '</span>';
  });
  return { html, tokens };
}

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function unmask(out) {
  return decode(String(out).replace(/<\/?span[^>]*>/gi, ''));
}

function decode(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/* ---------- plain HTTPS POST, no dependencies ---------- */
function request(opts, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request(opts, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; if (data.length > 4e6) req.destroy(); });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || 12000, () => {
      req.destroy(new Error('The translation service did not respond in time'));
    });
    if (body) req.write(body);
    req.end();
  });
}

/* ---------- providers ---------- */
async function callGoogle(key, html, http) {
  const payload = JSON.stringify({ q: html, source: 'en', target: 'ar', format: 'html' });
  const r = await http({
    method: 'POST', host: PROVIDERS.google.host,
    path: '/language/translate/v2?key=' + encodeURIComponent(key),
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
  }, payload);
  let j;
  try { j = JSON.parse(r.body); } catch (e) { throw new Error('Unreadable reply from Google'); }
  if (r.status !== 200) {
    throw new Error((j.error && j.error.message) || ('Google returned HTTP ' + r.status));
  }
  const t = j.data && j.data.translations && j.data.translations[0];
  if (!t) throw new Error('Google returned no translation');
  return t.translatedText;
}

async function callDeepL(key, html, http) {
  const pro = !/:fx$/.test(key);
  const payload = JSON.stringify({
    text: [html], source_lang: 'EN', target_lang: 'AR',
    tag_handling: 'html', ignore_tags: ['span'],
  });
  const r = await http({
    method: 'POST', host: pro ? 'api.deepl.com' : PROVIDERS.deepl.host,
    path: '/v2/translate',
    headers: {
      'content-type': 'application/json',
      'authorization': 'DeepL-Auth-Key ' + key,
      'content-length': Buffer.byteLength(payload),
    },
  }, payload);
  let j;
  try { j = JSON.parse(r.body); } catch (e) { throw new Error('Unreadable reply from DeepL'); }
  if (r.status !== 200) {
    throw new Error(j.message || ('DeepL returned HTTP ' + r.status));
  }
  const t = j.translations && j.translations[0];
  if (!t) throw new Error('DeepL returned no translation');
  return t.text;
}

/* ---------- public ---------- */
async function translate(provider, key, text, http) {
  const src = String(text || '').trim();
  if (!src) return '';
  if (!PROVIDERS[provider]) throw new Error('Unknown translation provider: ' + provider);
  if (!key) throw new Error('No API key saved for ' + PROVIDERS[provider].label);

  const send = http || request;
  const { html, tokens } = mask(src);
  const raw = provider === 'google'
    ? await callGoogle(key, html, send)
    : await callDeepL(key, html, send);
  const out = unmask(raw).replace(/\s+/g, ' ').trim();
  if (!out) throw new Error('The translation came back empty');

  // every protected code must survive, otherwise this is not usable output
  const missing = tokens.filter(t => out.indexOf(t) === -1);
  if (missing.length) {
    const e = new Error('Part numbers were altered in translation: ' + missing.slice(0, 3).join(', '));
    e.mangled = true;
    throw e;
  }
  return out;
}

module.exports = { translate, PROVIDERS, mask, unmask, decode, _request: request };
