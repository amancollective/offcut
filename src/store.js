// Offcut's data, kept in the data folder:
//   config.json     your OpenAI key and settings (readable by its owner only)
//   offcut.json     videos, their clips and this month's usage
//   videos/         each uploaded video, as uploaded
//   transcripts/    each video's transcript, as JSON
//   clips/          each rendered clip
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STYLES } from './captions.js';

export class InputError extends Error {}
const id = () => crypto.randomBytes(6).toString('hex');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round = (n) => Math.round(n * 1000) / 1000;

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export const DEFAULTS = { openaiKey: '', transcribeModel: 'whisper-1', suggestModel: '', language: '', monthlyMinutes: 600, monthlySuggestions: 60, maxUploadMB: 4096, style: 'bold', accent: '#FF4A2E', handle: '' };

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    for (const d of ['videos', 'transcripts', 'clips', 'tmp']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'offcut.json');
    this.config = { ...DEFAULTS, ...readJson(this.configFile, {}) };
    const d = readJson(this.dataFile, {});
    this.videos = d.videos ?? [];
    this.usage = d.usage ?? { month: '', minutes: 0, suggestions: 0 };
    // Work that was running when the server stopped didn't finish.
    for (const v of this.videos) {
      if (v.job && (v.job.status === 'queued' || v.job.status === 'working')) v.job = { kind: v.job.kind, status: 'failed', error: 'Offcut restarted before this finished. Try again.' };
      for (const c of v.clips) if (c.render?.status === 'queued' || c.render?.status === 'working') c.render = { status: 'failed', error: 'Offcut restarted before this finished. Try again.' };
    }
  }
  iso() { return new Date(this.now()).toISOString(); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { videos: this.videos, usage: this.usage }); }

  // ----- usage -----
  month() {
    const m = this.iso().slice(0, 7);
    if (this.usage.month !== m) this.usage = { month: m, minutes: 0, suggestions: 0 };
    return this.usage;
  }
  left() {
    const u = this.month();
    return { minutes: Math.max(0, this.config.monthlyMinutes - u.minutes), suggestions: Math.max(0, this.config.monthlySuggestions - u.suggestions) };
  }
  spendMinutes(seconds) {
    const mins = Math.ceil(seconds / 60);
    if (mins > this.left().minutes) throw new InputError(`Transcribing this video needs ${mins} minutes and ${this.left().minutes} are left this month. Raise the limit in Settings, or use a captions file.`);
    this.usage.minutes += mins;
    this.save();
  }
  spendSuggestion() {
    if (this.left().suggestions <= 0) throw new InputError(`You've used this month's ${this.config.monthlySuggestions} suggestion runs. Raise the limit in Settings, or pick clips from the transcript.`);
    this.usage.suggestions++;
    this.save();
  }

  setSettings(input = {}) {
    const c = this.config;
    if (input.openaiKey === null) c.openaiKey = '';
    else if (typeof input.openaiKey === 'string' && input.openaiKey.trim()) {
      const k = input.openaiKey.trim();
      if (/\s/.test(k) || k.length > 300) throw new InputError('That doesn\'t look like an OpenAI key.');
      c.openaiKey = k;
    }
    for (const f of ['transcribeModel', 'suggestModel']) {
      if (input[f] === undefined) continue;
      const v = text(input[f], 80);
      if (v && !/^[\w.:-]+$/.test(v)) throw new InputError('A model name has letters, numbers, dots and dashes only.');
      if (f === 'transcribeModel' && !v) throw new InputError('Give a transcribing model, like whisper-1.');
      c[f] = v;
    }
    if (input.language !== undefined) { const v = text(input.language, 5).toLowerCase(); if (v && !/^[a-z]{2,3}$/.test(v)) throw new InputError('The language is a two-letter code like en or es, or empty to let OpenAI tell.'); c.language = v; }
    for (const [f, max] of [['monthlyMinutes', 100000], ['monthlySuggestions', 10000], ['maxUploadMB', 100000]]) {
      if (input[f] === undefined) continue;
      const n = Number(input[f]);
      if (!(Number.isInteger(n) && n >= 0 && n <= max)) throw new InputError('Limits are whole numbers.');
      c[f] = n;
    }
    if (input.style !== undefined) { if (!STYLES[input.style]) throw new InputError('Choose Bold, Boxed or Minimal.'); c.style = input.style; }
    if (input.accent !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(input.accent)) throw new InputError('The colour should look like #FF4A2E.'); c.accent = input.accent.toUpperCase(); }
    if (input.handle !== undefined) c.handle = text(input.handle, 40);
    this.saveConfig();
  }

  // ----- videos -----
  video(vid) { return this.videos.find((v) => v.id === vid) ?? null; }
  videoFile(v) { return path.join(this.dir, 'videos', `${v.id}${v.ext}`); }
  transcriptFile(vid) { return path.join(this.dir, 'transcripts', `${vid}.json`); }
  newVideoId() { return id(); }
  addVideo({ vid, name, ext, size, info }) {
    const v = { id: vid, name: text(name, 120) || 'Video', ext, size, duration: info.duration, width: info.width, height: info.height, hasVideo: info.video, uploadedAt: this.iso(), transcript: null, job: null, clips: [] };
    this.videos.unshift(v);
    this.save();
    return v;
  }
  renameVideo(vid, name) { const v = this.video(vid); if (!v) return null; const n = text(name, 120); if (!n) throw new InputError('Give the video a name.'); v.name = n; this.save(); return v; }
  removeVideo(vid) {
    const v = this.video(vid);
    if (!v) return false;
    if (v.job?.status === 'working' || v.clips.some((c) => c.render?.status === 'working')) throw new InputError('Wait until Offcut has finished working on this video.');
    for (const f of [this.videoFile(v), this.transcriptFile(v.id), ...v.clips.map((c) => this.clipFile(c.id))]) fs.rmSync(f, { force: true });
    this.videos = this.videos.filter((x) => x !== v);
    this.save();
    return true;
  }
  transcript(vid) { return readJson(this.transcriptFile(vid), null); }
  setTranscript(vid, tr, source) {
    const v = this.video(vid);
    writeJson(this.transcriptFile(vid), tr);
    v.transcript = { source, segments: tr.segments.length, words: tr.words.length, at: this.iso() };
    this.save();
  }

  // ----- clips -----
  findClip(cid) { for (const v of this.videos) { const c = v.clips.find((x) => x.id === cid); if (c) return { video: v, clip: c }; } return null; }
  clipFile(cid) { return path.join(this.dir, 'clips', `${cid}.mp4`); }
  checkTimes(v, start, end) {
    const s = round(Number(start));
    const e = round(Number(end));
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e > v.duration + 0.01 || e - s < 1) throw new InputError('A clip needs a start and end inside the video, at least a second apart.');
    if (e - s > 180) throw new InputError('Keep clips to three minutes or less.');
    return [s, e];
  }
  addClip(vid, input, captions) {
    const v = this.video(vid);
    if (v.clips.length >= 100) throw new InputError('A video holds up to 100 clips. Remove some first.');
    const [start, end] = this.checkTimes(v, input.start, input.end);
    const c = { id: id(), title: text(input.title, 80) || 'Clip', kind: input.kind ?? 'mine', reason: text(input.reason, 240), start, end, style: this.config.style, framing: 'fill', x: 0.5, captions, captionsEdited: false, createdAt: this.iso(), render: null };
    v.clips.push(c);
    v.clips.sort((a, b) => a.start - b.start);
    this.save();
    return c;
  }
  removeClip(cid) {
    const f = this.findClip(cid);
    if (!f) return false;
    if (f.clip.render?.status === 'working') throw new InputError('Wait until this clip has finished rendering.');
    fs.rmSync(this.clipFile(cid), { force: true });
    f.video.clips = f.video.clips.filter((c) => c !== f.clip);
    this.save();
    return true;
  }
}
