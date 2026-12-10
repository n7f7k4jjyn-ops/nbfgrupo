'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const seed = require('./lib/verdant-agenda-seed.json');
const { storeBackup, backupConfigured } = require('./lib/drive-backup');

const LEGACY_ORIGIN = new URL('https://scpadmin.verdantcwb.com');
const PANEL_ORIGIN = process.env.ADMIN_ORIGIN ? new URL(process.env.ADMIN_ORIGIN) : null;
if (PANEL_ORIGIN && (!['http:', 'https:'].includes(PANEL_ORIGIN.protocol)
    || PANEL_ORIGIN.href !== PANEL_ORIGIN.origin + '/')) {
  throw new Error('ADMIN_ORIGIN deve conter apenas o protocolo e o domínio do painel.');
}
const HOSTINGER_ROOT = __dirname.match(/^(.*\/domains\/verdantcwb\.com\/scpadmin)\/hbuilds\//)?.[1];
const DATA_DIR = path.resolve(process.env.DATA_DIR || (HOSTINGER_ROOT ? path.join(HOSTINGER_ROOT, 'agenda-data') : path.join(__dirname, 'data')));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');
const SESSION_DIR = path.join(DATA_DIR, 'sessions');
const SESSION_TTL = 8 * 60 * 60 * 1000;
const ATTEMPT_WINDOW = 15 * 60 * 1000;
const MAX_UPLOAD = 5 * 1024 * 1024;
const FORMATS = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' };
const TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' };
const attempts = new Map();
let ready = false;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function initializeStorage() {
  if (ready) return;
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(EVENTS_FILE)) {
    const previous = [path.join(__dirname, 'data')];
    if (HOSTINGER_ROOT) {
      const versions = path.join(HOSTINGER_ROOT, 'hbuilds', 'versions');
      const builds = fs.existsSync(versions) ? fs.readdirSync(versions) : [];
      previous.push(...builds.sort().reverse().map(name => path.join(versions, name, 'nodejs', 'data')));
    }
    for (const source of previous) {
      if (source === DATA_DIR) continue;
      const oldUploads = path.join(source, 'uploads');
      if (fs.existsSync(oldUploads)) {
        for (const item of fs.readdirSync(oldUploads, { withFileTypes: true })) {
          if (!item.isFile() || !imageType(item.name)) continue;
          copyIfMissing(path.join(oldUploads, item.name), path.join(UPLOAD_DIR, item.name));
        }
      }
      const oldEvents = path.join(source, 'events.json');
      if (!fs.existsSync(EVENTS_FILE) && fs.existsSync(oldEvents)) copyIfMissing(oldEvents, EVENTS_FILE);
    }
  }
  ready = true;
}

function copyIfMissing(source, target) {
  try {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function loadEvents() {
  initializeStorage();
  try {
    const events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8'));
    if (!Array.isArray(events)) throw new Error('Agenda persistida inválida');
    return events;
  } catch (error) {
    if (error.code === 'ENOENT') return seed;
    throw error;
  }
}

function saveEvents(events) {
  const tmp = path.join(DATA_DIR, 'events-' + crypto.randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(events, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, EVENTS_FILE);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function mutateAgenda(change) {
  initializeStorage();
  const lock = path.join(DATA_DIR, 'agenda.lock');
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const current = fs.statSync(lock, { throwIfNoEntry: false });
    if (current && Date.now() - current.mtimeMs > 60_000) fs.rmdirSync(lock);
    fail(409, 'A agenda está sendo atualizada. Tente novamente.');
  }
  try {
    return change();
  } finally {
    fs.rmdirSync(lock);
  }
}

function revision(events) {
  return '"' + crypto.createHash('sha256').update(JSON.stringify(events)).digest('hex') + '"';
}

function isPanelHost(req) {
  const host = req.headers.host?.toLowerCase();
  if (PANEL_ORIGIN) return host === PANEL_ORIGIN.host;
  return Boolean(HOSTINGER_ROOT || host === LEGACY_ORIGIN.host);
}

function useSecureCookie(req) {
  if (PANEL_ORIGIN) return PANEL_ORIGIN.protocol === 'https:';
  return Boolean(HOSTINGER_ROOT || process.env.NODE_ENV === 'production' || isPanelHost(req) || req.socket.encrypted);
}

function cookieName(req) {
  return useSecureCookie(req) ? '__Host-verdant_admin' : 'verdant_admin';
}

function cookie(req, token, age) {
  return cookieName(req) + '=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age + (useSecureCookie(req) ? '; Secure' : '');
}

function sessionPath(req) {
  const prefix = cookieName(req) + '=';
  const token = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return path.join(SESSION_DIR, sessionKey(token));
}

function sessionKey(token) {
  return crypto.createHash('sha256').update(token).update('\0').update(process.env.ADMIN_PASSWORD || '').digest('hex');
}

function authenticated(req) {
  const file = sessionPath(req);
  if (!file) return false;
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return Boolean(stat && Date.now() - stat.mtimeMs < SESSION_TTL);
}

function createSession() {
  for (const name of fs.readdirSync(SESSION_DIR)) {
    const file = path.join(SESSION_DIR, name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs >= SESSION_TTL) fs.rmSync(file, { force: true });
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(SESSION_DIR, sessionKey(token)), '', { mode: 0o600, flag: 'wx' });
  return token;
}

function sameOriginMutation(req) {
  if (req.headers['x-requested-with'] !== 'verdant-admin') return false;
  if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return false;
  const origin = req.headers.origin;
  const expected = PANEL_ORIGIN?.origin || (HOSTINGER_ROOT
    ? LEGACY_ORIGIN.origin
    : (useSecureCookie(req) ? 'https://' : 'http://') + req.headers.host);
  return !origin || origin === expected;
}

function sendJson(req, res, status, data, headers = {}) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function readBody(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      fail(413, 'Conteúdo muito grande');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Envie os dados em JSON.');
  const buffer = await readBody(req, 1024 * 1024);
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    fail(400, 'JSON inválido');
  }
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function checkedUrl(value) {
  const url = text(value, 1000);
  if (!url) return '';
  if (/[\\|\u0000-\u0020\u007f]/.test(url) || !/^(?:\/(?!\/)|https?:\/\/)/i.test(url) || !URL.canParse(url, LEGACY_ORIGIN)) {
    fail(400, 'Use um endereço válido começando com /, https:// ou http://.');
  }
  const parsed = new URL(url, LEGACY_ORIGIN);
  if (parsed.username || parsed.password) fail(400, 'Endereço de mídia ou link inválido.');
  if (PANEL_ORIGIN && parsed.origin === PANEL_ORIGIN.origin && uploadReference(url)) {
    return parsed.pathname + parsed.search + parsed.hash;
  }
  return url;
}

function uploadReference(value) {
  if (!value || !URL.canParse(value, LEGACY_ORIGIN)) return '';
  const url = new URL(value, LEGACY_ORIGIN);
  if (url.origin !== LEGACY_ORIGIN.origin && url.origin !== PANEL_ORIGIN?.origin) return '';
  if (!url.pathname.startsWith('/uploads/')) return '';
  try {
    const name = decodeURIComponent(url.pathname.slice('/uploads/'.length));
    return name === path.basename(name) ? name : '';
  } catch {
    return '';
  }
}

function mediaReferences(event) {
  return [event.image, event.video, event.cardVideo, event.highlightVideo, event.link, ...(event.gallery || []), ...(event.slides || [])];
}

function normalizeEvents(input) {
  if (!Array.isArray(input) || input.length > 200) fail(400, 'A agenda aceita até 200 eventos.');
  const ids = new Set();
  return input.map(e => {
    const title = text(e?.title, 120);
    if (!title) fail(400, 'Todo evento precisa de título.');
    const id = text(e.id, 60) || crypto.randomUUID();
    if (ids.has(id)) fail(400, 'Há eventos com o mesmo identificador.');
    ids.add(id);
    const date = text(e.date, 10);
    const stamp = new Date(date + 'T00:00:00Z');
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+stamp) || stamp.toISOString().slice(0, 10) !== date)) {
      fail(400, 'Data inválida em ' + title + '.');
    }
    const urls = values => (Array.isArray(values) ? values.slice(0, 40).map(checkedUrl).filter(Boolean) : []);
    const event = {
      id, title, date,
      time: text(e.time, 60),
      location: text(e.location, 160),
      summary: text(e.summary, 240),
      description: text(e.description, 12000),
      image: checkedUrl(e.image),
      alt: text(e.alt, 240),
      imageWidth: Number.isInteger(e.imageWidth) && e.imageWidth > 0 && e.imageWidth <= 20000 ? e.imageWidth : null,
      imageHeight: Number.isInteger(e.imageHeight) && e.imageHeight > 0 && e.imageHeight <= 20000 ? e.imageHeight : null,
      gallery: urls(e.gallery),
      slides: urls(e.slides),
      video: checkedUrl(e.video),
      cardVideo: checkedUrl(e.cardVideo),
      highlightVideo: checkedUrl(e.highlightVideo),
      featured: e.featured === true,
      color: /^#[a-f0-9]{6}$/i.test(e.color) ? e.color : '',
      link: checkedUrl(e.link),
      linkLabel: text(e.linkLabel, 70),
      published: e.published === true,
    };
    if (event.published && (!event.date || !event.time || !event.image)) fail(400, 'Preencha data, horário e arte para publicar ' + title + '.');
    for (const value of mediaReferences(event)) {
      const name = uploadReference(value);
      if (name && !fs.statSync(path.join(UPLOAD_DIR, name), { throwIfNoEntry: false })?.isFile()) {
        fail(409, 'A mídia ' + name + ' não está disponível para ' + title + '.');
      }
    }
    return event;
  });
}

function imageType(name) {
  const ext = path.extname(name).toLowerCase();
  return TYPES[Object.hasOwn(FORMATS, ext) ? FORMATS[ext] : ext === '.svg' ? 'svg' : ''];
}

function listMedia() {
  return fs.readdirSync(UPLOAD_DIR, { withFileTypes: true })
    .filter(item => item.isFile() && imageType(item.name))
    .map(({ name }) => ({ name, url: '/uploads/' + encodeURIComponent(name) }));
}

async function createMedia(req) {
  let original;
  try {
    original = decodeURIComponent(String(req.headers['x-file-name'] || ''));
  } catch {
    fail(400, 'Nome de arquivo inválido.');
  }
  const ext = path.extname(original).toLowerCase();
  if (!Object.hasOwn(FORMATS, ext)) fail(415, 'Envie uma imagem JPG, PNG ou WebP.');
  const data = await readBody(req, MAX_UPLOAD);
  const signature = {
    jpeg: data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff,
    png: data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    webp: data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP',
  };
  if (!signature[FORMATS[ext]]) fail(415, 'O conteúdo não corresponde ao formato da imagem.');
  let clean;
  try {
    const image = sharp(data, { limitInputPixels: 24_000_000, failOn: 'warning' });
    const metadata = await image.metadata();
    if (metadata.format !== FORMATS[ext] || metadata.pages > 1) fail(415, 'O conteúdo deve corresponder ao formato de uma imagem estática.');
    clean = await image.rotate().toFormat(metadata.format).toBuffer();
  } catch (error) {
    if (error.status) throw error;
    fail(415, 'Imagem inválida ou acima do limite de 24 megapixels.');
  }
  const base = path.basename(original, path.extname(original)).normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) || 'imagem';
  const name = base + '-' + crypto.randomUUID() + ext;
  const pending = path.join(DATA_DIR, name + '.tmp');
  try {
    fs.writeFileSync(pending, clean, { flag: 'wx', mode: 0o600 });
    fs.renameSync(pending, path.join(UPLOAD_DIR, name));
  } finally {
    fs.rmSync(pending, { force: true });
  }
  return { name, url: '/uploads/' + encodeURIComponent(name) };
}

function loginAllowed(req, password) {
  const key = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
  const entry = attempts.get(key);
  if (entry?.count >= 8 || (!entry && attempts.size >= 2048)) fail(429, 'Muitas tentativas. Aguarde 15 minutos.');
  const digest = value => crypto.createHash('sha256').update(value).digest();
  if (!crypto.timingSafeEqual(digest(typeof password === 'string' ? password : ''), digest(process.env.ADMIN_PASSWORD))) {
    attempts.set(key, { count: (entry?.count || 0) + 1, until: entry?.until || now + ATTEMPT_WINDOW });
    fail(401, 'Senha incorreta');
  }
  attempts.delete(key);
}

async function handleApi(req, res, pathname) {
  const method = req.method;
  const route = pathname.slice('/admin/api'.length);
  const json = (status, data, headers) => sendJson(req, res, status, data, headers);
  if (!process.env.ADMIN_PASSWORD) fail(503, 'Senha administrativa pendente de configuração na hospedagem.');
  if (method !== 'GET' && !sameOriginMutation(req)) fail(403, 'Requisição não autorizada');
  initializeStorage();

  if (route === '/login' && method === 'POST') {
    const body = await readJson(req);
    loginAllowed(req, body?.password);
    const oldSession = sessionPath(req);
    if (oldSession) fs.rmSync(oldSession, { force: true });
    return json(200, { ok: true }, { 'Set-Cookie': cookie(req, createSession(), SESSION_TTL / 1000) });
  }

  if (!authenticated(req)) fail(401, 'Não autenticado');
  if (route === '/logout' && method === 'POST') {
    fs.rmSync(sessionPath(req), { force: true });
    return json(200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) });
  }
  if (route === '/me' && method === 'GET') return json(200, { ok: true });
  if (route === '/overview' && method === 'GET') {
    const events = loadEvents();
    return json(200, { events: events.length, published: events.filter(e => e.published !== false).length,
      media: listMedia().length, node: process.version, uptimeSeconds: Math.round(process.uptime()),
      driveBackup: backupConfigured() });
  }
  if (route === '/backup' && method === 'POST') {
    if (!backupConfigured()) fail(503, 'Configure a conexão com o Google Drive na hospedagem.');
    const snapshot = mutateAgenda(() => ({ events: loadEvents(), media: listMedia().map(item => item.name) }));
    return json(201, await storeBackup({ ...snapshot, uploadDirectory: UPLOAD_DIR }));
  }
  if (route === '/events' && method === 'GET') {
    const events = loadEvents();
    return json(200, events, { ETag: revision(events) });
  }
  if (route === '/events' && method === 'PUT') {
    const input = await readJson(req);
    const events = mutateAgenda(() => {
      if (req.headers['if-match'] !== revision(loadEvents())) fail(409, 'A agenda mudou em outra aba. Reabra a agenda antes de salvar.');
      const normalized = normalizeEvents(input);
      saveEvents(normalized);
      return normalized;
    });
    return json(200, events, { ETag: revision(events) });
  }
  if (route === '/media' && method === 'GET') return json(200, listMedia());
  if (route === '/media' && method === 'POST') return json(201, await createMedia(req));
  if (route.startsWith('/media/') && method === 'DELETE') {
    const name = route.slice('/media/'.length);
    if (name !== path.basename(name) || !imageType(name)) fail(400, 'Arquivo inválido');
    mutateAgenda(() => {
      if (loadEvents().some(event => mediaReferences(event).some(value => uploadReference(value) === name))) {
        fail(409, 'Esta mídia está vinculada a um evento. Remova o vínculo na agenda antes de apagar.');
      }
      try {
        fs.unlinkSync(path.join(UPLOAD_DIR, name));
      } catch (error) {
        if (error.code === 'ENOENT') fail(404, 'Arquivo não encontrado');
        throw error;
      }
    });
    return json(200, { ok: true });
  }
  return json(404, { error: 'Rota não encontrada' });
}

function handle(req, res, pathname) {
  const readable = req.method === 'GET' || req.method === 'HEAD';
  const run = action => {
    Promise.resolve().then(action).catch(error => {
      if (!error.status) console.error('Erro na agenda Verdant:', error.message);
      if (!res.headersSent) sendJson(req, res, error.status || 500, { error: error.status ? error.message : 'Erro interno da agenda' });
      else res.destroy();
    });
    return true;
  };
  if (pathname.startsWith('/admin/api/')) return run(() => handleApi(req, res, pathname));
  if (readable && pathname === '/api/events.json') {
    return run(() => sendJson(req, res, 200, loadEvents().filter(e => e.published !== false), { 'Access-Control-Allow-Origin': '*' }));
  }
  if (readable && pathname.startsWith('/uploads/')) {
    return run(() => {
      initializeStorage();
      const name = pathname.slice('/uploads/'.length);
      const type = imageType(name);
      if (!type || name !== path.basename(name)) fail(404, 'Arquivo não encontrado');
      const file = path.join(UPLOAD_DIR, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) fail(404, 'Arquivo não encontrado');
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
  }
  return false;
}

module.exports = { handle, isPanelHost };
