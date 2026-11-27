const fs = require('node:fs');
const path = require('node:path');

function loadEnv(filePath = path.resolve(process.cwd(), '.env')) {
 if (!fs.existsSync(filePath)) return {};
 const loaded = {};
 const raw = fs.readFileSync(filePath, 'utf8');
 for (const line of raw.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eq = trimmed.indexOf('=');
  if (eq <= 0) continue;
  const key = trimmed.slice(0, eq).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
  let val = trimmed.slice(eq + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
   val = val.slice(1, -1);
  }
  if (process.env[key] === undefined) {
   process.env[key] = val;
   loaded[key] = val;
  }
 }
 return loaded;
}

module.exports = { loadEnv };
