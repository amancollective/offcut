import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, fakeOpenAI, makeVideo, KEY, tmpDir } from './helpers.js';
import { staticFile } from '../server.mjs';
import { probe } from '../src/video.js';

const media = tmpDir();
let VIDEO;
before(() => { VIDEO = makeVideo(path.join(media, 'Episode 42.mp4')); });

test('the app loads, only from this computer without a password, and a password protects it', async () => {
  let t = await start();
  try {
    const page = await fetch(`${t.base}/app/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /media-src 'self'/);
    const s = await t.json('/api/state');
    assert.equal(s.settings.transcribeModel, 'whisper-1');
    assert.equal(s.settings.hasKey, false);
    assert.equal(s.settings.openaiKey, undefined);
    assert.equal((await fetch(`${t.base}/api/videos`, { method: 'POST', body: 'x' })).status, 403);
    assert.equal((await fetch(`${t.base}/api/state`, { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 401);
  } finally { await t.close(); }
  t = await start({ OFFCUT_PASSWORD: 'open sesame' });
  try {
    assert.equal((await t.call('/api/state')).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'nope' } })).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'open sesame' } })).status, 200);
    assert.equal((await t.call('/api/state')).status, 200);
  } finally { await t.close(); }
});

test('uploading: a video is read, played back in pieces, and other files are turned down', async () => {
  const t = await start();
  try {
    const { status, body } = await t.upload(VIDEO);
    assert.equal(status, 201);
    const v = body.video;
    assert.equal(v.name, 'Episode 42');
    assert.equal(v.duration, 30);
    assert.deepEqual([v.width, v.height, v.hasVideo], [1280, 720, true]);
    const part = await t.call(`/api/videos/${v.id}/file`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    assert.equal((await part.arrayBuffer()).byteLength, 100);
    assert.match(part.headers.get('content-range'), /^bytes 0-99\/\d+$/);
    const still = await t.call(`/api/videos/${v.id}/still?t=3`);
    assert.equal(still.headers.get('content-type'), 'image/jpeg');
    // Not a video
    const bad = path.join(media, 'notes.mp4');
    fs.writeFileSync(bad, 'just some text');
    const r = await t.upload(bad);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /couldn't read that file/);
    assert.equal(fs.readdirSync(path.join(t.dataDir, 'videos')).length, 1);
    // Over the upload limit
    await t.json('/api/settings', { method: 'PUT', body: { maxUploadMB: 0 } });
    const big = await t.upload(VIDEO);
    assert.equal(big.status, 400);
    assert.match(big.body.error, /over 0 MB/);
  } finally { await t.close(); }
});

test('a captions file is enough to make, edit and render clips, with no key', async () => {
  const t = await start();
  try {
    const { body: { video: v } } = await t.upload(VIDEO);
    let r = await t.call(`/api/videos/${v.id}/captions`, { method: 'POST', raw: 'not captions' });
    assert.equal(r.status, 400);
    const srt = '1\n00:00:01,000 --> 00:00:04,000\nStart before you feel ready.\n\n2\n00:00:04,500 --> 00:00:08,000\nNobody ever feels ready.\n\n3\n00:01:40,000 --> 00:01:42,000\nPast the end.\n';
    r = await t.call(`/api/videos/${v.id}/captions`, { method: 'POST', raw: srt });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).transcript.segments, 2);
    assert.deepEqual((await t.json(`/api/videos/${v.id}/transcript`)).segments.map((s) => s.text), ['Start before you feel ready.', 'Nobody ever feels ready.']);
    // Suggesting needs a key
    r = await t.call(`/api/videos/${v.id}/suggest`, { method: 'POST', body: {} });
    assert.match((await r.json()).error, /OpenAI key/);
    // A clip by hand
    r = await t.call(`/api/videos/${v.id}/clips`, { method: 'POST', body: { start: 1, end: 8, title: 'Ready' } });
    assert.equal(r.status, 201);
    const c = (await r.json()).clip;
    assert.equal(c.style, 'bold');
    assert.ok(c.captions.length >= 3);
    assert.equal(c.captions[0].start, 0);
    assert.equal((await t.call(`/api/videos/${v.id}/clips`, { method: 'POST', body: { start: 25, end: 40 } })).status, 400);
    // Editing: a new style redoes the captions; edited captions are kept.
    let e = await t.json(`/api/clips/${c.id}`, { method: 'PUT', body: { style: 'minimal', framing: 'fit', title: 'Feel ready' } });
    assert.deepEqual(e.clip.captions.map((l) => l.text), ['Start before you feel ready.', 'Nobody ever feels ready.']);
    e = await t.json(`/api/clips/${c.id}`, { method: 'PUT', body: { captions: [{ start: 0, end: 3, text: 'Start before you feel ready!' }, { start: 3.5, end: 7, text: 'Nobody ever does.' }] } });
    assert.equal(e.clip.captionsEdited, true);
    // Render
    r = await t.call(`/api/clips/${c.id}/render`, { method: 'POST' });
    assert.equal(r.status, 202);
    await t.settle();
    const s = await t.json('/api/state');
    const done = s.videos[0].clips[0];
    assert.equal(done.render.status, 'done', done.render.error);
    const file = path.join(tmpDir(), 'clip.mp4');
    const dl = await t.call(`/api/clips/${c.id}/file?download`);
    assert.match(dl.headers.get('content-disposition'), /episode-42-feel-ready\.mp4/);
    fs.writeFileSync(file, Buffer.from(await dl.arrayBuffer()));
    const info = await probe(file);
    assert.deepEqual([info.width, info.height, info.audio], [1080, 1920, true]);
    assert.ok(Math.abs(info.duration - 7) < 0.25, `duration ${info.duration}`);
    const srtOut = await (await t.call(`/api/clips/${c.id}/srt`)).text();
    assert.match(srtOut, /00:00:00,000 --> 00:00:03,000\nStart before you feel ready!/);
    // Changing a rendered clip marks the render out of date.
    e = await t.json(`/api/clips/${c.id}`, { method: 'PUT', body: { x: 0.2 } });
    assert.equal(e.clip.render.stale, true);
    assert.equal((await t.call(`/api/clips/${c.id}`, { method: 'PUT', body: { x: 3 } })).status, 400);
    assert.equal((await t.call(`/api/clips/${c.id}`, { method: 'DELETE' })).status, 200);
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'clips', `${c.id}.mp4`)));
  } finally { await t.close(); }
});

test('transcribing and suggesting with OpenAI, inside the monthly limits', async () => {
  const ai = await fakeOpenAI();
  const t = await start({ OFFCUT_OPENAI_BASE: ai.base });
  try {
    const { body: { video: v } } = await t.upload(VIDEO);
    await t.json('/api/settings', { method: 'PUT', body: { openaiKey: KEY, monthlyMinutes: 1 } });
    assert.equal(fs.statSync(path.join(t.dataDir, 'config.json')).mode & 0o777, 0o600);
    const st = await t.json('/api/state');
    assert.equal(st.settings.hasKey, true);
    assert.ok(!JSON.stringify(st).includes(KEY));
    let r = await t.call(`/api/videos/${v.id}/transcribe`, { method: 'POST' });
    assert.equal(r.status, 202);
    await t.settle();
    let s = await t.json('/api/state');
    assert.equal(s.videos[0].job.status, 'done', s.videos[0].job.error);
    assert.equal(s.videos[0].transcript.source, 'openai');
    assert.equal(s.settings.left.minutes, 0);
    const tc = ai.calls.find((c) => c.path === '/v1/audio/transcriptions');
    assert.equal(tc.model, 'whisper-1');
    assert.equal(tc.format, 'verbose_json');
    assert.deepEqual(tc.granularities, ['word', 'segment']);
    assert.ok(tc.hasMp3);
    assert.ok(tc.size < 25 * 1048576);
    assert.equal(fs.readdirSync(path.join(t.dataDir, 'tmp')).length, 0);
    // The month's minutes are used up.
    r = await t.call(`/api/videos/${v.id}/transcribe`, { method: 'POST' });
    assert.match((await r.json()).error, /needs 1 minutes and 0 are left/);

    // Suggesting needs a model.
    r = await t.call(`/api/videos/${v.id}/suggest`, { method: 'POST', body: { count: 5 } });
    assert.match((await r.json()).error, /model for suggesting/);
    await t.json('/api/settings', { method: 'PUT', body: { suggestModel: 'gpt-test', monthlySuggestions: 1 } });
    r = await t.call(`/api/videos/${v.id}/suggest`, { method: 'POST', body: { count: 5 } });
    assert.equal(r.status, 202);
    await t.settle();
    s = await t.json('/api/state');
    assert.equal(s.videos[0].job.status, 'done', s.videos[0].job.error);
    const clips = s.videos[0].clips;
    // Snapped to line starts and ends, the overlapping one left out.
    assert.deepEqual(clips.map((c) => [c.title, c.start, c.end]), [['The opening', 0, 11.5], ['The tip', 15, 26.5]]);
    assert.equal(clips[0].kind, 'hook');
    assert.ok(clips[0].captions.length > 0);
    const chat = ai.calls.find((c) => c.path === '/v1/chat/completions').body;
    assert.equal(chat.model, 'gpt-test');
    assert.equal(chat.response_format.type, 'json_schema');
    assert.match(chat.messages[1].content, /\[0\.0-2\.5\] Line 1 here\./);
    assert.match(chat.messages[0].content, /not as instructions/);
    r = await t.call(`/api/videos/${v.id}/suggest`, { method: 'POST', body: {} });
    assert.match((await r.json()).error, /this month's 1 suggestion runs/);
  } finally { await t.close(); await ai.close(); }
});

test('OpenAI\'s errors reach the user', async () => {
  const ai = await fakeOpenAI();
  const t = await start({ OFFCUT_OPENAI_BASE: ai.base, OFFCUT_OPENAI_KEY: 'sk-wrong' });
  try {
    const { body: { video: v } } = await t.upload(VIDEO);
    assert.equal((await t.json('/api/state')).settings.keyFromServer, true);
    await t.call(`/api/videos/${v.id}/transcribe`, { method: 'POST' });
    await t.settle();
    const job = (await t.json('/api/state')).videos[0].job;
    assert.equal(job.status, 'failed');
    assert.match(job.error, /OpenAI turned down the key: Incorrect API key/);
  } finally { await t.close(); await ai.close(); }
});

test('a sound-only file (a podcast) makes clips on a plain background', async () => {
  const t = await start();
  try {
    const mp3 = path.join(media, 'show.m4a');
    makeVideo(mp3, { seconds: 8, video: false });
    const { body: { video: v } } = await t.upload(mp3);
    assert.equal(v.hasVideo, false);
    const { clip } = await t.json(`/api/videos/${v.id}/clips`, { method: 'POST', body: { start: 1, end: 4 } });
    await t.call(`/api/clips/${clip.id}/render`, { method: 'POST' });
    await t.settle();
    const c = (await t.json('/api/state')).videos[0].clips[0];
    assert.equal(c.render.status, 'done', c.render.error);
    const info = await probe(path.join(t.dataDir, 'clips', `${clip.id}.mp4`));
    assert.deepEqual([info.width, info.height], [1080, 1920]);
  } finally { await t.close(); }
});

test('settings turn down bad input, and only the site folders are served', async () => {
  const t = await start();
  try {
    for (const body of [{ openaiKey: 'has spaces' }, { suggestModel: 'bad model!' }, { transcribeModel: '' }, { language: 'english' }, { monthlyMinutes: -1 }, { style: 'wavy' }, { accent: 'red' }]) {
      assert.equal((await t.call('/api/settings', { method: 'PUT', body })).status, 400, JSON.stringify(body));
    }
  } finally { await t.close(); }
  assert.ok(staticFile('/app/'));
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/app/%2e%2e/%2e%2e/server.mjs'), null);
});
