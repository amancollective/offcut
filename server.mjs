// Runs Offcut.
//   /app/   the app: videos, transcripts, suggested clips, editing and export
// Settings:
//   PORT, HOST              where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   OFFCUT_PASSWORD         the password (needed when not on your own computer)
//   OFFCUT_OPENAI_KEY       your OpenAI key (or enter it in Settings)
//   OFFCUT_DATA_DIR         where everything is kept (default ./data)
//   OFFCUT_TRUST_PROXY      set to 1 behind a proxy such as Render's
//   OFFCUT_SECRET           signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Store, InputError } from './src/store.js';
import { parseCaptions, wordsFromSegments, joinTranscripts, captionLines, toAss, toSrt, STYLES } from './src/captions.js';
import { hasFfmpeg, probe, audioPieces, still, renderClip } from './src/video.js';
import { transcribePiece, suggestClips, OpenAIError } from './src/openai.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const MEDIA = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'clip';
const ID = '([a-f0-9]{12})';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'demo', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch } = {}) {
  const dir = dataDir ?? env.OFFCUT_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.OFFCUT_PASSWORD || '';
  const trustProxy = env.OFFCUT_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const key = () => env.OFFCUT_OPENAI_KEY || store.config.openaiKey || '';
  const base = env.OFFCUT_OPENAI_BASE || undefined;

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'owner' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 2e6) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.'); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req, 500000);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }
  /** Sends a file, with Range support so the browser can seek in a video. */
  function sendMedia(req, res, file, type, extra = {}) {
    const size = fs.statSync(file).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', ...extra };
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : size - 1;
      start = Math.max(0, start); end = Math.min(size - 1, end);
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, 'Content-Length': size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  // ----- the work queue: one job at a time, because ffmpeg is heavy -----
  const queue = [];
  let busy = false;
  const pump = async () => {
    if (busy) return;
    const job = queue.shift();
    if (!job) return;
    busy = true;
    try { await job(); } catch (e) { log(e); }
    busy = false;
    pump();
  };
  const enqueue = (fn) => { queue.push(fn); pump(); };
  const failMessage = (e) => (e instanceof OpenAIError || e instanceof InputError ? e.message : `Something went wrong: ${e.message}`);

  function videoJob(v, kind, work) {
    v.job = { kind, status: 'queued', at: store.iso() };
    store.save();
    enqueue(async () => {
      v.job.status = 'working';
      store.save();
      try { Object.assign(v.job, await work() ?? {}); v.job.status = 'done'; } catch (e) { v.job = { kind, status: 'failed', error: failMessage(e) }; if (!(e instanceof OpenAIError)) log(e); }
      store.save();
    });
  }

  async function transcribe(v) {
    const tmp = path.join(dir, 'tmp', v.id);
    try {
      const pieces = await audioPieces(store.videoFile(v), tmp, v.duration);
      if (!pieces.length) throw new InputError('This video has no sound to transcribe.');
      const parts = [];
      for (const p of pieces) parts.push(await transcribePiece({ key: key(), base, file: p.file, offset: p.offset, model: store.config.transcribeModel, language: store.config.language, fetch: doFetch }));
      const tr = joinTranscripts(parts);
      if (!tr.segments.length) throw new InputError('OpenAI heard no speech in this video.');
      store.setTranscript(v.id, tr, 'openai');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  async function suggest(v, count) {
    const tr = store.transcript(v.id);
    const found = await suggestClips({ key: key(), base, model: store.config.suggestModel, segments: tr.segments, duration: v.duration, count, fetch: doFetch });
    let added = 0;
    for (const s of found) {
      if (v.clips.some((c) => s.start < c.end && s.end > c.start)) continue; // already have a clip there
      store.addClip(v.id, s, captionLines(tr, s.start, s.end, store.config.style));
      added++;
    }
    return { added };
  }

  function renderJob(v, c) {
    c.render = { status: 'queued', at: store.iso() };
    store.save();
    enqueue(async () => {
      c.render.status = 'working';
      store.save();
      const ass = path.join(dir, 'tmp', `${c.id}.ass`);
      const out = path.join(dir, 'tmp', `${c.id}.mp4`);
      try {
        fs.writeFileSync(ass, toAss(c.captions, { style: c.style, accent: store.config.accent, handle: store.config.handle }));
        await renderClip({ input: store.videoFile(v), out, start: c.start, end: c.end, framing: c.framing, x: c.x, assFile: ass, hasVideo: v.hasVideo });
        fs.renameSync(out, store.clipFile(c.id));
        c.render = { status: 'done', at: store.iso(), size: fs.statSync(store.clipFile(c.id)).size };
      } catch (e) {
        c.render = { status: 'failed', error: failMessage(e) };
        log(e);
      } finally { fs.rmSync(ass, { force: true }); fs.rmSync(out, { force: true }); }
      store.save();
    });
  }

  const state = async () => ({
    videos: store.videos,
    settings: { ...store.config, openaiKey: undefined, hasKey: Boolean(key()), keyFromServer: Boolean(env.OFFCUT_OPENAI_KEY), left: store.left() },
    styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.name])),
    ffmpeg: await hasFfmpeg(),
    setup: { passwordSet: Boolean(password) },
  });
  const needKey = () => { if (!key()) throw new InputError('Add your OpenAI key in Settings first, or use a captions file.'); };
  const notIdle = (v) => { if (v.job?.status === 'queued' || v.job?.status === 'working') throw new InputError('Offcut is already working on this video. Wait until it has finished.'); };

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-offcut'] !== '1') return send(res, 403, { error: 'Sign in from the app.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set OFFCUT_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-offcut'] !== '1') return send(res, 403, { error: 'Changes must come from the app.' });

    if (route === '/api/state' && method === 'GET') return send(res, 200, await state());
    if (route === '/api/settings' && method === 'PUT') { store.setSettings(await readJson(req)); return send(res, 200, { ok: true }); }

    if (route === '/api/videos' && method === 'POST') {
      if (!(await hasFfmpeg())) throw new InputError('Offcut needs ffmpeg on the server to read video. Install it, or use the Docker image, which has it.');
      const name = decodeURIComponent(String(req.headers['x-filename'] ?? 'Video'));
      const ext = path.extname(name).toLowerCase();
      const vid = store.newVideoId();
      const v = { id: vid, ext: MEDIA[ext] ? ext : '.media' };
      const file = store.videoFile(v);
      const max = store.config.maxUploadMB * 1048576;
      let size = 0;
      const counter = new Transform({ transform(chunk, _e, cb) { size += chunk.length; if (size > max) cb(new InputError(`That file is over ${store.config.maxUploadMB} MB. Raise the upload limit in Settings.`)); else cb(null, chunk); } });
      try {
        await pipeline(req, counter, fs.createWriteStream(file));
        let info;
        try { info = await probe(file); } catch { throw new InputError('Offcut couldn\'t read that file. Use a video or audio file such as MP4, MOV, WebM or MP3.'); }
        if (!(info.duration > 0)) throw new InputError('That file has no length.');
        if (!info.audio && !info.video) throw new InputError('That file has no video or sound.');
        return send(res, 201, { video: store.addVideo({ vid, name: name.replace(/\.[a-z0-9]+$/i, ''), ext: v.ext, size, info }) });
      } catch (e) {
        fs.rmSync(file, { force: true });
        if (e instanceof InputError) { res.setHeader('Connection', 'close'); throw e; }
        throw e;
      }
    }
    if ((m = new RegExp(`^/api/videos/${ID}$`).exec(route))) {
      if (method === 'PUT') { const v = store.renameVideo(m[1], (await readJson(req)).name); return v ? send(res, 200, { video: v }) : send(res, 404, { error: 'That video isn\'t here.' }); }
      if (method === 'DELETE') return store.removeVideo(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That video isn\'t here.' });
    }
    if ((m = new RegExp(`^/api/videos/${ID}/(file|still|transcript|transcribe|captions|suggest|clips)$`).exec(route))) {
      const v = store.video(m[1]);
      if (!v) return send(res, 404, { error: 'That video isn\'t here.' });
      const what = m[2];
      if (what === 'file' && (method === 'GET' || method === 'HEAD')) return sendMedia(req, res, store.videoFile(v), MEDIA[v.ext] ?? 'application/octet-stream');
      if (what === 'still' && method === 'GET') {
        if (!v.hasVideo) return send(res, 404, { error: 'This is sound only.' });
        const at = Math.min(v.duration - 0.1, Math.max(0, Number(url.searchParams.get('t') ?? Math.min(5, v.duration / 2)) || 0));
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
        return res.end(await still(store.videoFile(v), at));
      }
      if (what === 'transcript' && method === 'GET') {
        const tr = store.transcript(v.id);
        return tr ? send(res, 200, { segments: tr.segments }) : send(res, 404, { error: 'This video has no transcript yet.' });
      }
      if (what === 'transcribe' && method === 'POST') {
        needKey(); notIdle(v);
        store.spendMinutes(v.duration);
        videoJob(v, 'transcribe', () => transcribe(v));
        return send(res, 202, { job: v.job });
      }
      if (what === 'captions' && method === 'POST') {
        notIdle(v);
        let segments;
        try { segments = parseCaptions((await readBody(req, 5e6)).toString('utf8')); } catch (e) { throw new InputError(e.message); }
        segments = segments.filter((s) => s.start < v.duration);
        if (!segments.length) throw new InputError('None of those captions fall inside this video.');
        store.setTranscript(v.id, { segments, words: wordsFromSegments(segments) }, 'captions file');
        return send(res, 200, { transcript: v.transcript });
      }
      if (what === 'suggest' && method === 'POST') {
        needKey(); notIdle(v);
        if (!v.transcript) throw new InputError('Transcribe the video, or add a captions file, first.');
        if (!store.config.suggestModel) throw new InputError('Choose a model for suggesting clips in Settings first.');
        const count = Math.min(10, Math.max(1, Number((await readJson(req)).count) || 5));
        store.spendSuggestion();
        videoJob(v, 'suggest', () => suggest(v, count));
        return send(res, 202, { job: v.job });
      }
      if (what === 'clips' && method === 'POST') {
        const b = await readJson(req);
        const tr = store.transcript(v.id);
        const [start, end] = store.checkTimes(v, b.start, b.end);
        return send(res, 201, { clip: store.addClip(v.id, { ...b, kind: 'mine' }, tr ? captionLines(tr, start, end, store.config.style) : []) });
      }
    }
    if ((m = new RegExp(`^/api/clips/${ID}$`).exec(route))) {
      if (method === 'DELETE') return store.removeClip(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That clip isn\'t here.' });
      if (method === 'PUT') {
        const f = store.findClip(m[1]);
        if (!f) return send(res, 404, { error: 'That clip isn\'t here.' });
        const { video: v, clip: c } = f;
        if (c.render?.status === 'working' || c.render?.status === 'queued') throw new InputError('Wait until this clip has finished rendering.');
        const b = await readJson(req);
        let redo = false;
        if (b.title !== undefined) c.title = String(b.title).replace(/\s+/g, ' ').trim().slice(0, 80) || 'Clip';
        if (b.start !== undefined || b.end !== undefined) { [c.start, c.end] = store.checkTimes(v, b.start ?? c.start, b.end ?? c.end); redo = true; }
        if (b.style !== undefined) { if (!STYLES[b.style]) throw new InputError('Choose Bold, Boxed or Minimal.'); if (b.style !== c.style) redo = true; c.style = b.style; }
        if (b.framing !== undefined) { if (!['fill', 'fit'].includes(b.framing)) throw new InputError('Choose Fill or Fit.'); c.framing = b.framing; }
        if (b.x !== undefined) { const x = Number(b.x); if (!(x >= 0 && x <= 1)) throw new InputError('The position is between 0 and 1.'); c.x = Math.round(x * 1000) / 1000; }
        if (Array.isArray(b.captions)) {
          const dur = c.end - c.start;
          c.captions = b.captions.slice(0, 600).map((l) => ({ start: Math.max(0, Number(l.start) || 0), end: Math.min(dur, Number(l.end) || 0), text: String(l.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) })).filter((l) => l.text && l.end > l.start);
          c.captionsEdited = true;
        } else if (redo) {
          const tr = store.transcript(v.id);
          c.captions = tr ? captionLines(tr, c.start, c.end, c.style) : [];
          c.captionsEdited = false;
        }
        if (c.render?.status === 'done') c.render.stale = true;
        store.save();
        return send(res, 200, { clip: c });
      }
    }
    if ((m = new RegExp(`^/api/clips/${ID}/(render|file|srt)$`).exec(route))) {
      const f = store.findClip(m[1]);
      if (!f) return send(res, 404, { error: 'That clip isn\'t here.' });
      const { video: v, clip: c } = f;
      const name = `${slug(v.name)}-${slug(c.title)}`;
      if (m[2] === 'render' && method === 'POST') {
        if (c.render?.status === 'working' || c.render?.status === 'queued') throw new InputError('This clip is already rendering.');
        renderJob(v, c);
        return send(res, 202, { render: c.render });
      }
      if (m[2] === 'file' && (method === 'GET' || method === 'HEAD')) {
        if (c.render?.status !== 'done') return send(res, 404, { error: 'Render this clip first.' });
        return sendMedia(req, res, store.clipFile(c.id), 'video/mp4', url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${name}.mp4"` } : {});
      }
      if (m[2] === 'srt' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/x-subrip; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.srt"`, 'Cache-Control': 'no-store' });
        return res.end(toSrt(c.captions));
      }
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  Object.assign(server, { store, password, idle: () => !busy && queue.length === 0 });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.requestTimeout = 0; // big uploads take a while
  server.listen(port, process.env.HOST || '127.0.0.1', async () => {
    console.log(`Offcut is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No OFFCUT_PASSWORD set, so it only works from this computer.');
    if (!(await hasFfmpeg())) console.log('  ffmpeg isn\'t installed. Offcut needs it to read and cut video: install ffmpeg, or use the Docker image.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
