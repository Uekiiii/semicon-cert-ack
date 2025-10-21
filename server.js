import express from 'express';
import path from 'path';
import fs from 'fs';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import xss from 'xss';
import XLSX from 'xlsx';

dotenv.config();

const app = express();
const __dirnameResolved = path.resolve();

// Folders
const DATA_DIR = path.join(__dirnameResolved, 'data');
const SIGN_DIR = path.join(DATA_DIR, 'signatures');
const LOG_FILE = path.join(DATA_DIR, 'acks.csv');
const CERTS_DIR = path.join(__dirnameResolved, 'public', 'certs');

// Ensure directories exist
for (const dir of [DATA_DIR, SIGN_DIR, CERTS_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(LOG_FILE)) {
  fs.writeFileSync(LOG_FILE, 'timestamp,name,ic,email,program,batch,ip\n');
}

app.use(helmet());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirnameResolved, 'public')));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

// === Excel manifest loader (multi-file) ===
function loadAllCertMaps() {
  const map = new Map();
  if (!fs.existsSync(DATA_DIR)) return map;

  const files = fs.readdirSync(DATA_DIR).filter(f => /^cert_map.*\.xlsx$/i.test(f));

  for (const f of files) {
    const fp = path.join(DATA_DIR, f);
    try {
      const wb = XLSX.readFile(fp);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });

      for (const r of rows) {
        const email = String(r.email || '').trim().toLowerCase();
        const name  = String(r.name  || '').trim().toLowerCase();
        const fileRel = String(r.filename || '').trim();
        const batch = String(r.batch || '').trim().toLowerCase(); // optional

        if (!fileRel) continue;

        // non-batch
        if (email) map.set(`email:${email}`, fileRel);
        if (name)  map.set(`name:${name}`,  fileRel);

        // batch-aware (still supported if you keep batch column)
        if (batch) {
          if (email) map.set(`email_batch:${email}|${batch}`, fileRel);
          if (name)  map.set(`name_batch:${name}|${batch}`,  fileRel);
        }
      }
      console.log(`Loaded ${rows.length} rows from ${f}`);
    } catch (e) {
      console.error(`Failed loading ${f}:`, e);
    }
  }
  return map;
}

let CERT_MAP = loadAllCertMaps();

try {
  fs.watch(DATA_DIR, { persistent: false }, (eventType, filename) => {
    if (filename && /^cert_map.*\.xlsx$/i.test(filename)) {
      try {
        CERT_MAP = loadAllCertMaps();
        console.log('cert maps reloaded after change in:', filename);
      } catch (e) {
        console.error('Failed reloading cert maps:', e);
      }
    }
  });
} catch (_) {}

function sanitizeFilenameSegment(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9@._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function nowISO() {
  return new Date().toISOString();
}

function csvEscape(val) {
  const s = String(val ?? '');
  return '"' + s.replace(/"/g, '""') + '"';
}

// Core route: backend requires ONLY email + acknowledge
app.post('/ack', async (req, res) => {
  try {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || '';
    const { name, ic, email, program, batch, acknowledge, signatureDataUrl } = req.body || {};

    // 🔐 Backend validation (relaxed): email + acknowledge only
    if (!email || acknowledge !== true) {
      return res.status(400).json({ ok: false, message: 'Please provide email and tick acknowledgment.' });
    }

    // Sanitize inputs (name/ic/program/batch optional)
    const clean = {
      name: xss(String(name || '').trim()),
      ic: xss(String(ic || '').trim()),
      email: xss(String(email).trim().toLowerCase()),
      program: xss(String(program || 'Semicon').trim()),
      batch: xss(String(batch || '').trim())
    };

    // (Signature removed in UI; ignore if passed)
    if (signatureDataUrl && /^data:image\/(png|jpeg);base64,/.test(signatureDataUrl)) {
      const ext = signatureDataUrl.includes('jpeg') ? 'jpg' : 'png';
      const b64 = signatureDataUrl.split(',')[1];
      const fileName = `${Date.now()}_${sanitizeFilenameSegment(clean.email)}.${ext}`;
      const savedSignaturePath = path.join(SIGN_DIR, fileName);
      fs.writeFileSync(savedSignaturePath, Buffer.from(b64, 'base64'));
    }

    // Log to CSV for audit
    const line = [
      nowISO(),
      csvEscape(clean.name),
      csvEscape(clean.ic),
      csvEscape(clean.email),
      csvEscape(clean.program),
      csvEscape(clean.batch),
      xss(ip)
    ].join(',') + '\n';
    fs.appendFileSync(LOG_FILE, line);

    // ===== Certificate lookup =====
    // Prefer email (primary key), then email+batch if present in map, then name.
    const batchKey = clean.batch.toLowerCase();
    const emailKey = clean.email.toLowerCase();
    const nameKey  = clean.name.toLowerCase();

    let certRel = null;

    // 1) email+batch (if batch provided and exists in map)
    if (batchKey) {
      certRel =
        CERT_MAP.get(`email_batch:${emailKey}|${batchKey}`) ||
        CERT_MAP.get(`name_batch:${nameKey}|${batchKey}`);
    }

    // 2) email only (primary)
    if (!certRel) {
      certRel = CERT_MAP.get(`email:${emailKey}`);
    }

    // 3) name only (fallback)
    if (!certRel && nameKey) {
      certRel = CERT_MAP.get(`name:${nameKey}`);
    }

    // 4) filename convention fallback (email.pdf / name.pdf)
    if (!certRel) {
      const emailPdf = path.join(CERTS_DIR, `${sanitizeFilenameSegment(clean.email)}.pdf`);
      const namePdf  = nameKey ? path.join(CERTS_DIR, `${sanitizeFilenameSegment(clean.name)}.pdf`) : null;
      if (fs.existsSync(emailPdf)) certRel = path.relative(CERTS_DIR, emailPdf);
      else if (namePdf && fs.existsSync(namePdf)) certRel = path.relative(CERTS_DIR, namePdf);
    }

    if (!certRel) {
      return res.status(404).json({ ok: false, message: 'Certificate file not found. Please contact the organizer.' });
    }

    // Resolve and issue token
    const certAbs = path.resolve(CERTS_DIR, certRel);
    const certsRoot = path.resolve(CERTS_DIR);
    if (!certAbs.startsWith(certsRoot)) {
      return res.status(400).json({ ok: false, message: 'Invalid certificate path.' });
    }
    if (!fs.existsSync(certAbs)) {
      return res.status(404).json({ ok: false, message: 'Certificate path does not exist.' });
    }

    const token = jwt.sign({
      email: clean.email,
      cert: path.relative(CERTS_DIR, certAbs)
    }, JWT_SECRET, { expiresIn: '15m' });

    const downloadUrl = `${BASE_URL}/download/${token}`;
    return res.json({ ok: true, downloadUrl });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false, message: 'Server error' });
  }
});

// Token-protected download
app.get('/download/:token', (req, res) => {
  const { token } = req.params;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const file = path.resolve(CERTS_DIR, payload.cert);
    const certsRoot = path.resolve(CERTS_DIR);
    if (!file.startsWith(certsRoot)) return res.status(400).send('Bad path');
    if (!fs.existsSync(file)) return res.status(404).send('File not found');
    res.download(file, path.basename(file));
  } catch (e) {
    return res.status(401).send('Invalid or expired link. Please resubmit the acknowledgment form.');
  }
});

// Health check
app.get('/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Semicon Cert Ack app running on ${BASE_URL}`);
});
