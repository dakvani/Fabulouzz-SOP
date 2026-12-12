'use strict';
/* Reads sop\.env (KEY=VALUE lines) into process.env, so this PC can use the same
   Supabase database as the hosted copy without the password living in start.bat
   or in git (.gitignore keeps .env out). Values already set in the environment win.
   Not used on Vercel, where the variables come from the project settings. */
const fs = require('fs');
const path = require('path');

function loadEnvFile(file = path.join(__dirname, '..', '.env')) {
  if (process.env.VERCEL) return [];
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return []; }
  const set = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) { process.env[m[1]] = v; set.push(m[1]); }
  }
  return set;
}

module.exports = { loadEnvFile };
