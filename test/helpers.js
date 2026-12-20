import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'offcut-test-'));
export const NOW = Date.parse('2027-03-10T12:00:00Z');
export const KEY = 'sk-test-0123456789';

/** A made-up video from ffmpeg: a test pattern with a tone. */
export function makeVideo(file, { seconds = 30, width = 1280, height = 720, video = true } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  if (video) args.push('-f', 'lavfi', '-i', `testsrc=size=${width}x${height}:rate=25:duration=${seconds}`);
  args.push('-f', 'lavfi', '-i', `sine=frequency=330:duration=${seconds}`);
  if (video) args.push('-c:v', 'libx264', '-preset', 'ultrafast');
  args.push('-c:a', 'aac', '-shortest', file);
  execFileSync('ffmpeg', args);
  return file;
}

/**
 * A pretend OpenAI. Transcribing a piece of sound gives a line every 3 seconds
 * ("Line 1." and so on, counted from the piece's start); suggesting gives the clips in state.suggestions.
 */
export async function fakeOpenAI() {
  const calls = [];
  const state = { suggestions: [{ title: 'The opening', kind: 'hook', start: 0.4, end: 11.8, reason: 'It starts strong.' }, { title: 'Overlap', kind: 'quote', start: 6, end: 14, reason: 'Overlaps the first.' }, { title: 'The tip', kind: 'tip', start: 15.2, end: 26.9, reason: 'Useful.' }], fail: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const call = { path: req.url, auth: req.headers.authorization, type: req.headers['content-type'], size: body.length };
    calls.push(call);
    const out = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return out(401, { error: { message: 'Incorrect API key provided.' } });
    if (state.fail) return out(429, { error: { message: state.fail } });
    if (req.url === '/v1/audio/transcriptions') {
      const text = body.toString('latin1');
      call.model = /name="model"\r\n\r\n([^\r]+)/.exec(text)?.[1];
      call.granularities = [...text.matchAll(/name="timestamp_granularities\[\]"\r\n\r\n([^\r]+)/g)].map((m) => m[1]);
      call.format = /name="response_format"\r\n\r\n([^\r]+)/.exec(text)?.[1];
      call.hasMp3 = /Content-Type: audio\/mpeg/.test(text);
      const segments = [];
      const words = [];
      for (let i = 0; i < 10; i++) {
        const s = i * 3;
        segments.push({ start: s, end: s + 2.5, text: ` Line ${i + 1} here.` });
        words.push({ word: 'Line', start: s, end: s + 0.8 }, { word: String(i + 1), start: s + 0.8, end: s + 1.5 }, { word: 'here.', start: s + 1.5, end: s + 2.5 });
      }
      return out(200, { text: '', segments, words });
    }
    if (req.url === '/v1/chat/completions') {
      const j = JSON.parse(body.toString('utf8'));
      call.body = j;
      return out(200, { choices: [{ message: { content: JSON.stringify({ clips: state.suggestions }) } }] });
    }
    out(404, { error: { message: 'Not found' } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, state, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export async function start(env = {}, { dataDir = tmpDir(), clock = { t: NOW } } = {}) {
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, raw, headers = {} } = {}) => {
    const h = { ...(method !== 'GET' ? { 'X-Offcut': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const r = await fetch(base + p, { method, headers: h, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  const settle = async () => { for (let i = 0; i < 3000 && !server.idle(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const upload = async (file, name = path.basename(file)) => {
    const r = await call('/api/videos', { method: 'POST', raw: fs.readFileSync(file), headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name) } });
    return { status: r.status, body: await r.json() };
  };
  return { server, base, call, json, settle, upload, dataDir, clock, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
