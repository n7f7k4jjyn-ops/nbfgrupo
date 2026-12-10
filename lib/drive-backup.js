'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');

const DRIVE_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id';
const FILE_TYPE = 'application/gzip';
const CONFIG = ['DRIVE_BACKUP_FOLDER_ID', 'DRIVE_CLIENT_ID', 'DRIVE_CLIENT_SECRET', 'DRIVE_REFRESH_TOKEN'];
let uploading = false;

function backupConfigured() {
  return CONFIG.every(key => Boolean(process.env[key]));
}

async function request(url, options, timeout = 15000) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (response.ok) return response;
  await response.body?.cancel();
  throw new Error('Google Drive retornou HTTP ' + response.status + '.');
}

async function* archive({ events, media, uploadDirectory }, timestamp) {
  yield JSON.stringify({ version: 1, createdAt: timestamp, events }).slice(0, -1) + ',"media":[';
  for (const [index, name] of media.entries()) {
    const file = await fs.promises.open(path.join(uploadDirectory, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let data;
    try {
      data = await file.readFile();
    } finally {
      await file.close();
    }
    yield (index ? ',' : '') + JSON.stringify({ name, base64: data.toString('base64') });
  }
  yield ']}';
}

async function upload(file, name) {
  const tokenResponse = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.DRIVE_CLIENT_ID,
      client_secret: process.env.DRIVE_CLIENT_SECRET,
      refresh_token: process.env.DRIVE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const { access_token: token } = await tokenResponse.json();
  if (!token) throw new Error('Google não devolveu um token de acesso.');
  const { size } = await fs.promises.stat(file);
  const session = await request(DRIVE_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-Upload-Content-Type': FILE_TYPE,
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify({ name, parents: [process.env.DRIVE_BACKUP_FOLDER_ID], mimeType: FILE_TYPE }),
  });
  const location = session.headers.get('location');
  await session.body?.cancel();
  if (!location || new URL(location).origin !== 'https://www.googleapis.com') {
    throw new Error('Google Drive não devolveu uma sessão de upload válida.');
  }
  const stream = fs.createReadStream(file);
  try {
    const response = await request(location, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': FILE_TYPE,
        'Content-Length': String(size),
      },
      body: stream,
      duplex: 'half',
    }, 60000);
    const { id } = await response.json();
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new Error('Google Drive não confirmou o arquivo.');
    }
    return { name, url: 'https://drive.google.com/file/d/' + id + '/view' };
  } finally {
    stream.destroy();
  }
}

async function storeBackup(snapshot) {
  if (uploading) {
    throw Object.assign(new Error('Já há um backup em andamento.'), { status: 409 });
  }
  uploading = true;
  let directory;
  try {
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'verdant-drive-'));
    const now = new Date().toISOString();
    const name = 'verdant-' + now.replace(/[:.]/g, '-') + '-' + crypto.randomUUID().slice(0, 8) + '.json.gz';
    const file = path.join(directory, name);
    await pipeline(Readable.from(archive(snapshot, now)), createGzip(), fs.createWriteStream(file, { mode: 0o600 }));
    return await upload(file, name);
  } catch (error) {
    const message = error.code === 'ENOENT'
      ? 'Uma arte mudou durante o backup. Tente novamente.'
      : 'O backup não foi confirmado no Google Drive. Verifique a conexão e tente novamente.';
    console.error('Falha no backup Verdant:', error.code || error.name);
    throw Object.assign(new Error(message), { status: 502 });
  } finally {
    try {
      if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
    } finally {
      uploading = false;
    }
  }
}

module.exports = { backupConfigured, storeBackup };
