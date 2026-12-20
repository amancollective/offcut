// The Offcut app. It talks to the Offcut server, which keeps the videos, calls
// OpenAI with your key and cuts the clips with ffmpeg. On GitHub Pages (or with
// #demo) it shows a made-up episode, and nothing leaves the page.
const $ = (id) => document.getElementById(id);
const DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || location.hash === '#demo' || sessionStorage.getItem('offcut:demo') === '1';
if (location.hash === '#demo') { sessionStorage.setItem('offcut:demo', '1'); history.replaceState(null, '', '#videos'); }

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 5000); }
const showError = (id, msg) => { $(id).textContent = msg || ''; $(id).hidden = !msg; };
function clock(sec) {
  const s = Math.max(0, Math.round(sec * 10) / 10);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
/** Reads 75, 1:15, 1:15.5 or 1:02:03 as seconds. */
function readClock(text) {
  const parts = String(text).trim().split(':');
  if (!parts.length || parts.length > 3 || parts.some((p) => p === '' || Number.isNaN(Number(p)))) return NaN;
  return parts.reduce((t, p) => t * 60 + Number(p), 0);
}
/** A time to type in, like 12:04 or 12:04.5. */
function stamp(n) {
  const t = Math.round(n * 10) / 10;
  const whole = Math.floor(t);
  const tenth = Math.round((t - whole) * 10);
  return tenth ? `${clock(whole)}.${tenth}` : clock(whole);
}
const secs = (n) => `${Math.round(n)} second${Math.round(n) === 1 ? '' : 's'}`;

// ----- talking to the server -----
class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }
const server = {
  async call(path, { method = 'GET', body, raw, headers = {} } = {}) {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'X-Offcut': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    } catch { throw new ApiError('Offcut isn\'t answering. Is the server running?', 0, {}); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(j.error || `Something went wrong (${res.status}).`, res.status, j);
    return j;
  },
  state() { return this.call('../api/state'); },
  upload(file, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '../api/videos');
      x.setRequestHeader('X-Offcut', '1');
      x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch { /* empty */ } if (x.status < 300) resolve(j); else reject(new ApiError(j.error || `Upload failed (${x.status}).`, x.status, j)); };
      x.onerror = () => reject(new ApiError('The upload stopped. Check the connection and try again.', 0, {}));
      x.send(file);
    });
  },
  renameVideo(id, name) { return this.call(`../api/videos/${id}`, { method: 'PUT', body: { name } }); },
  removeVideo(id) { return this.call(`../api/videos/${id}`, { method: 'DELETE' }); },
  transcript(id) { return this.call(`../api/videos/${id}/transcript`); },
  transcribe(id) { return this.call(`../api/videos/${id}/transcribe`, { method: 'POST' }); },
  captions(id, text) { return this.call(`../api/videos/${id}/captions`, { method: 'POST', raw: text, headers: { 'Content-Type': 'text/plain' } }); },
  suggest(id, count) { return this.call(`../api/videos/${id}/suggest`, { method: 'POST', body: { count } }); },
  addClip(id, body) { return this.call(`../api/videos/${id}/clips`, { method: 'POST', body }); },
  saveClip(id, body) { return this.call(`../api/clips/${id}`, { method: 'PUT', body }); },
  removeClip(id) { return this.call(`../api/clips/${id}`, { method: 'DELETE' }); },
  render(id) { return this.call(`../api/clips/${id}/render`, { method: 'POST' }); },
  saveSettings(body) { return this.call('../api/settings', { method: 'PUT', body }); },
  login(password) { return this.call('../api/login', { method: 'POST', body: { password } }); },
  videoUrl: (v) => `../api/videos/${v.id}/file`,
  stillUrl: (v, t) => (v.hasVideo ? `../api/videos/${v.id}/still?t=${Math.round(t)}` : null),
  clipUrl: (c, download) => `../api/clips/${c.id}/file${download ? '?download' : ''}`,
  srtUrl: (c) => `../api/clips/${c.id}/srt`,
};

// ----- the demo: the same calls, kept in this page -----
function demoBackend() {
  const LINES = [
    [0, 'Welcome back to Small Steps, the show about building things on the side.'], [6.5, 'Today I want to talk about the thing that kept me stuck for years.'],
    [721.5, 'So we talked about launching, and everyone asks when they should start.'], [724.2, 'Start before you feel ready.'], [726.4, 'Nobody ever feels ready.'], [728.6, 'Not the founders you look up to, not the people with the big audiences.'], [733.9, 'You get ready by starting. That was the whole lesson for me.'],
    [1896.0, 'Honestly? The best advice I got was the advice I ignored for ten years.'], [1901.2, 'A friend told me to ship the ugly version and let people tell me what was wrong.'], [1907.8, 'I spent a decade polishing things nobody had asked for.'], [1913.0, 'The first thing I shipped ugly made more in a month than all of that.'],
    [2836.0, 'Your first version is supposed to be a little embarrassing.'], [2839.6, 'If it isn\'t, you waited too long.'], [2842.4, 'Embarrassing means you learned something in public, which is the fastest way to learn.'],
    [3480.0, 'That\'s it for this week. Thanks for listening.'],
  ];
  const segments = LINES.map(([s, text], i) => ({ start: s, end: Math.min(LINES[i + 1]?.[0] ?? s + 5, s + text.length / 14 + 0.6), text }));
  const lines = (from, to) => {
    const out = [];
    for (const seg of segments.filter((x) => x.start >= from - 0.1 && x.end <= to + 0.1)) {
      const words = seg.text.split(' ');
      const per = (seg.end - seg.start) / words.length;
      for (let i = 0; i < words.length; i += 3) out.push({ start: +(seg.start - from + i * per).toFixed(2), end: +(seg.start - from + Math.min(words.length, i + 3) * per).toFixed(2), text: words.slice(i, i + 3).join(' ') });
    }
    return out;
  };
  let n = 0;
  const id = () => `demo${String(++n).padStart(8, '0')}`;
  const clip = (title, kind, start, end, reason) => ({ id: id(), title, kind, reason, start, end, style: 'bold', framing: 'fill', x: 0.5, captions: lines(start, end), captionsEdited: false, render: { status: 'done' } });
  const v = { id: id(), name: 'Episode 42 (example)', duration: 3492, width: 1920, height: 1080, hasVideo: true, transcript: { source: 'openai', segments: segments.length }, job: null, clips: [] };
  v.clips.push(clip('Start before you feel ready', 'hook', 721.5, 739.1, 'A clear, quotable point with a strong first line.'));
  v.clips.push(clip('The advice I ignored', 'story', 1896, 1918.3, 'A short story with a payoff at the end.'));
  v.clips.push(clip('Ship it embarrassing', 'quote', 2836, 2849.2, 'A line people will want to share.'));
  const s = {
    videos: [v],
    settings: { hasKey: true, keyFromServer: false, transcribeModel: 'whisper-1', suggestModel: 'gpt-4o-mini', language: '', monthlyMinutes: 600, monthlySuggestions: 60, maxUploadMB: 4096, style: 'bold', accent: '#FF4A2E', handle: '@smallsteps', left: { minutes: 541, suggestions: 59 } },
    styles: { bold: 'Bold', boxed: 'Boxed', minimal: 'Minimal' }, ffmpeg: true, setup: { passwordSet: false },
  };
  const find = (cid) => v.clips.find((c) => c.id === cid);
  const ok = (x = { ok: true }) => Promise.resolve(JSON.parse(JSON.stringify(x)));
  const no = (msg) => Promise.reject(new ApiError(msg, 400, {}));
  return {
    state: () => ok(s),
    upload: () => no('In the demo you can\'t add your own videos. Run your own Offcut to clip them.'),
    renameVideo(vid, name) { v.name = name; return ok(); },
    removeVideo: () => no('The demo episode stays, so there\'s something to look at.'),
    transcript: () => ok({ segments }),
    transcribe: () => no('This episode already has a transcript.'),
    captions: () => no('In the demo you can\'t add captions files.'),
    suggest() {
      v.job = { kind: 'suggest', status: 'working' };
      setTimeout(() => {
        const extra = clip('Welcome to the show', 'hook', 0, 11.9, 'Sets up what the show is about.');
        if (!v.clips.some((c) => c.start === 0)) v.clips.unshift(extra);
        v.job = { kind: 'suggest', status: 'done', added: v.clips.some((c) => c === extra) ? 1 : 0 };
        s.settings.left.suggestions--;
      }, 1200);
      return ok({ job: v.job });
    },
    addClip(vid, b) { const c = clip(b.title || 'My clip', 'mine', b.start, b.end, ''); c.render = null; v.clips.push(c); v.clips.sort((a, x) => a.start - x.start); return ok({ clip: c }); },
    saveClip(cid, b) {
      const c = find(cid);
      const redo = (b.start !== undefined && b.start !== c.start) || (b.end !== undefined && b.end !== c.end) || (b.style && b.style !== c.style);
      Object.assign(c, { ...b, captions: c.captions });
      if (b.captions) { c.captions = b.captions; c.captionsEdited = true; } else if (redo) { c.captions = lines(c.start, c.end); c.captionsEdited = false; }
      if (c.render?.status === 'done') c.render.stale = true;
      return ok({ clip: c });
    },
    removeClip(cid) { v.clips = v.clips.filter((c) => c.id !== cid); return ok(); },
    render(cid) { const c = find(cid); c.render = { status: 'working' }; setTimeout(() => { c.render = { status: 'done' }; }, 1200); return ok({ render: c.render }); },
    saveSettings(b) { for (const k of ['transcribeModel', 'suggestModel', 'language', 'monthlyMinutes', 'monthlySuggestions', 'maxUploadMB', 'style', 'accent', 'handle']) if (b[k] !== undefined) s.settings[k] = b[k]; return ok(); },
    login: () => ok(),
    videoUrl: () => null,
    stillUrl: () => '../demo/studio.svg',
    clipUrl: () => '#',
    srtUrl: () => '#',
    demo: true,
  };
}
const api = DEMO ? demoBackend() : server;

// ----- state -----
let S = null;
let selected = localStorage.getItem('offcut:selected') || '';
let pollTimer = null;
let transcriptFor = null;
let segments = [];
let pick = null; // { a, b } indexes into segments
const video = () => S?.videos.find((v) => v.id === selected) ?? S?.videos[0] ?? null;
const working = (x) => x && (x.status === 'queued' || x.status === 'working');

async function refresh() {
  clearTimeout(pollTimer);
  try { S = await api.state(); } catch (e) {
    if (e.status === 401) return showSignin(e.body?.passwordSet);
    $('offline').hidden = false;
    for (const t of TABS) $(t).hidden = true;
    return;
  }
  $('signin').hidden = true;
  $('offline').hidden = true;
  await render();
  const busy = S.videos.some((v) => working(v.job) || v.clips.some((c) => working(c.render)));
  if (busy) pollTimer = setTimeout(refresh, DEMO ? 500 : 2500);
}
function showSignin(passwordSet) {
  for (const t of TABS) $(t).hidden = true;
  $('signin').hidden = false;
  if (!passwordSet) showError('signin-error', 'Offcut only opens on the computer it runs on until a password is set. Set OFFCUT_PASSWORD on the server to use it from here.');
}
$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api.login($('password').value); $('password').value = ''; showError('signin-error', ''); await refresh(); } catch (err) { showError('signin-error', err.message); }
});
window.addEventListener('hashchange', () => { if (location.hash === '#demo') location.reload(); });

// ----- tabs -----
const TABS = ['videos', 'settings'];
function showTab() {
  if (!S) return;
  const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'videos';
  for (const t of TABS) $(t).hidden = t !== tab;
  for (const a of document.querySelectorAll('#tabs a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
window.addEventListener('hashchange', showTab);

async function render() {
  const st = S.settings;
  $('left').textContent = `${st.left.minutes} transcribing minutes left this month`;
  await renderVideos();
  renderSettings();
  showTab();
}

// ----- videos -----
async function renderVideos() {
  const cur = video();
  $('video-list').replaceChildren(...S.videos.map((v) => el('li', {}, el('button', { type: 'button', 'aria-current': v === cur ? 'true' : 'false', onclick: () => { selected = v.id; localStorage.setItem('offcut:selected', v.id); pick = null; renderVideos(); } },
    v.name, el('small', { text: `${clock(v.duration)} · ${v.clips.length} clip${v.clips.length === 1 ? '' : 's'}` })))));
  $('video').hidden = !cur;
  $('no-video').hidden = Boolean(cur);
  if (!cur) return;
  $('video-name').textContent = cur.name;
  $('video-meta').textContent = `${clock(cur.duration)} long${cur.hasVideo ? `, ${cur.width} by ${cur.height}` : ', sound only'}`;
  // 1. Transcript
  const job = cur.job;
  const tjob = job && job.kind === 'transcribe' ? job : null;
  $('transcript-actions').hidden = Boolean(cur.transcript) || working(tjob);
  const mins = Math.ceil(cur.duration / 60);
  $('transcribe').textContent = `Transcribe with OpenAI (${mins} min)`;
  $('transcribe').disabled = !S.settings.hasKey;
  $('transcribe').title = S.settings.hasKey ? '' : 'Add your OpenAI key in Settings first';
  $('transcript-lead').textContent = cur.transcript
    ? `From ${cur.transcript.source === 'openai' ? 'OpenAI' : 'a captions file'}, ${cur.transcript.segments} lines.`
    : S.settings.hasKey ? `Transcribe it with your OpenAI key (${mins} of your ${S.settings.left.minutes} minutes left this month), or add a captions file you already have.` : 'Add a captions file (SRT or VTT) you already have, or add your OpenAI key in Settings to transcribe it.';
  jobLine('transcript-job', tjob, { working: 'Transcribing. Long videos take a few minutes.', failed: 'Transcribing didn\'t work' });
  if (cur.transcript && transcriptFor !== cur.id) {
    try { segments = (await api.transcript(cur.id)).segments; transcriptFor = cur.id; } catch (e) { segments = []; toast(e.message); }
  }
  if (!cur.transcript) { segments = []; transcriptFor = null; }
  $('transcript-wrap').hidden = !cur.transcript;
  renderTranscript(cur);
  // 2. Clips
  const sjob = job && job.kind === 'suggest' ? job : null;
  $('suggest').disabled = !cur.transcript || !S.settings.hasKey || working(sjob) || !S.settings.suggestModel;
  $('clips-lead').textContent = !cur.transcript ? 'Once there\'s a transcript, Offcut can suggest clips, or you can pick lines yourself.'
    : !S.settings.hasKey || !S.settings.suggestModel ? 'Pick lines in the transcript to make clips. Add an OpenAI key and a model in Settings to have Offcut suggest them.'
      : 'Offcut reads the transcript and suggests moments that work on their own. Check each one before you post it.';
  jobLine('suggest-job', sjob, { working: 'Reading the transcript for strong moments.', failed: 'Suggesting didn\'t work', done: sjob?.added === 0 ? 'No new clips: the suggestions overlapped clips you already have.' : sjob?.added ? `${sjob.added} new clip${sjob.added === 1 ? '' : 's'} added.` : '' });
  $('clips').replaceChildren(...cur.clips.map((c) => clipCard(cur, c)));
}

function jobLine(id, job, words) {
  const p = $(id);
  if (!job || (job.status === 'done' && !words.done)) { p.hidden = true; return; }
  p.hidden = false;
  p.className = `job ${job.status}`;
  p.textContent = job.status === 'failed' ? `${words.failed}: ${job.error}` : job.status === 'done' ? words.done : working(job) ? words.working : '';
}

function renderTranscript(cur) {
  const ol = $('transcript');
  const inClip = (s) => cur.clips.some((c) => s.start >= c.start - 0.01 && s.end <= c.end + 0.01);
  ol.replaceChildren(...segments.map((s, i) => {
    const picked = pick && i >= Math.min(pick.a, pick.b ?? pick.a) && i <= Math.max(pick.a, pick.b ?? pick.a);
    return el('li', { class: `${picked ? 'picked' : ''} ${inClip(s) ? 'in-clip' : ''}`.trim(), tabindex: '0', onclick: () => choose(i), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(i); } } }, el('time', { text: clock(s.start) }), el('span', { text: s.text }));
  }));
  $('pick-row').hidden = !pick;
  if (pick) {
    const [a, b] = [Math.min(pick.a, pick.b ?? pick.a), Math.max(pick.a, pick.b ?? pick.a)];
    const len = segments[b].end - segments[a].start;
    $('pick-text').textContent = `${clock(segments[a].start)} to ${clock(segments[b].end)}, ${secs(len)}${pick.b === undefined ? '. Click the line it should end on.' : ''}`;
    $('pick-make').disabled = len < 1 || len > 180;
  }
}
function choose(i) {
  if (!pick || pick.b !== undefined) pick = { a: i };
  else pick.b = i;
  renderTranscript(video());
}
$('pick-clear').addEventListener('click', () => { pick = null; renderTranscript(video()); });
$('pick-make').addEventListener('click', async () => {
  const cur = video();
  const [a, b] = [Math.min(pick.a, pick.b ?? pick.a), Math.max(pick.a, pick.b ?? pick.a)];
  const title = segments[a].text.split(' ').slice(0, 7).join(' ').replace(/[.,!?;:]$/, '');
  try { await api.addClip(cur.id, { start: segments[a].start, end: segments[b].end, title }); pick = null; await refresh(); toast('Clip added. Edit it to check the captions and framing.'); } catch (e) { toast(e.message); }
});

function clipCard(v, c) {
  const r = c.render;
  const status = !r ? el('span', { class: 'status', text: 'Not rendered yet' })
    : r.status === 'done' ? el('span', { class: `status ${r.stale ? 'stale' : 'done'}`, text: r.stale ? 'Changed since it was rendered' : 'Ready' })
      : r.status === 'failed' ? el('span', { class: 'status failed', text: `Rendering didn't work: ${r.error}` })
        : el('span', { class: 'status', text: r.status === 'queued' ? 'Waiting to render' : 'Rendering' });
  const still = api.stillUrl(v, (c.start + c.end) / 2);
  const done = r?.status === 'done';
  return el('article', { class: 'clip' },
    still ? el('img', { src: still, alt: '', loading: 'lazy' }) : el('div', { class: 'noimg' }),
    el('div', {},
      el('h3', { text: c.title }),
      el('p', { class: 'mute' }, el('span', { class: `kind ${c.kind}`, text: c.kind === 'mine' ? 'yours' : c.kind }), `${clock(c.start)} to ${clock(c.end)}, ${secs(c.end - c.start)}`),
      c.reason ? el('p', { class: 'quiet', text: c.reason }) : null,
      status),
    el('div', { class: 'row' },
      el('button', { class: 'btn small', type: 'button', onclick: () => openEditor(v, c) }, 'Edit'),
      el('button', { class: 'btn small', type: 'button', disabled: working(r), onclick: () => doRender(c) }, done ? 'Render again' : 'Render'),
      done ? el('a', { class: 'btn small primary', href: api.clipUrl(c, true), download: '', onclick: demoOff }, 'Download') : null,
      el('a', { class: 'btn small', href: api.srtUrl(c), download: '', onclick: demoOff }, 'Captions file'),
      el('button', { class: 'btn small danger', type: 'button', onclick: async () => { if (!confirm(`Remove the clip "${c.title}"?`)) return; try { await api.removeClip(c.id); await refresh(); } catch (e) { toast(e.message); } } }, 'Remove')));
}
function demoOff(e) { if (api.demo) { e.preventDefault(); toast('Downloads are off in the demo.'); } }
async function doRender(c) { try { await api.render(c.id); await refresh(); } catch (e) { toast(e.message); } }

$('transcribe').addEventListener('click', async () => { try { await api.transcribe(video().id); await refresh(); } catch (e) { toast(e.message); } });
$('captions-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { await api.captions(video().id, await f.text()); transcriptFor = null; await refresh(); toast('Captions added.'); } catch (err) { toast(err.message); }
});
$('suggest').addEventListener('click', async () => { try { await api.suggest(video().id, Number($('suggest-count').value)); await refresh(); } catch (e) { toast(e.message); } });
$('rename').addEventListener('click', async () => {
  const v = video();
  const name = prompt('New name for this video', v.name);
  if (!name || !name.trim()) return;
  try { await api.renameVideo(v.id, name.trim()); await refresh(); } catch (e) { toast(e.message); }
});
$('remove-video').addEventListener('click', async () => {
  const v = video();
  if (!confirm(`Remove ${v.name}, its transcript and its clips? This can't be undone.`)) return;
  try { await api.removeVideo(v.id); selected = ''; await refresh(); } catch (e) { toast(e.message); }
});

// ----- uploading -----
async function uploadFile(file) {
  if (!file) return;
  $('upload-progress').hidden = false;
  const bar = $('upload-bar');
  const text = $('upload-text');
  const show = (p) => { bar.style.width = `${Math.round(p * 100)}%`; text.textContent = p < 1 ? `Uploading ${file.name}: ${Math.round(p * 100)}%` : 'Reading the video'; };
  show(0);
  try {
    const { video: v } = await api.upload(file, show);
    selected = v.id;
    localStorage.setItem('offcut:selected', v.id);
    await refresh();
  } catch (e) { toast(e.message); }
  $('upload-progress').hidden = true;
}
$('upload').addEventListener('change', (e) => { uploadFile(e.target.files[0]); e.target.value = ''; });
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFile(e.dataTransfer.files[0]); });

// ----- the clip editor -----
let ed = null; // { v, c, captions }
let playTimer = null;
function styleRadios(box, name, value) {
  box.querySelectorAll('label').forEach((l) => l.remove());
  for (const [k, n] of Object.entries(S.styles)) box.append(el('label', {}, el('input', { type: 'radio', name, value: k, checked: k === value }), ` ${n}`));
}
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
function openEditor(v, c) {
  ed = { v, c, captions: c.captions.map((l) => ({ ...l })), edited: false };
  $('ed-title').value = c.title;
  $('ed-start').value = stamp(c.start);
  $('ed-end').value = stamp(c.end);
  styleRadios($('ed-style'), 'edstyle', c.style);
  document.querySelector(`input[name="framing"][value="${c.framing}"]`).checked = true;
  $('ed-x').value = c.x;
  $('ed-captions-box').open = false;
  renderCaptionList();
  const url = api.videoUrl(v);
  $('pv-video').hidden = !url || !v.hasVideo;
  $('pv-img').hidden = Boolean(url && v.hasVideo);
  if (url && v.hasVideo) { $('pv-video').src = url; } else { $('pv-video').removeAttribute('src'); $('pv-img').src = api.stillUrl(v, c.start) ?? ''; }
  if (url && !v.hasVideo) { $('pv-video').src = url; } // sound only: plays the sound under a blank frame
  showError('editor-error', '');
  updatePreview(0);
  $('editor').showModal();
  if (url) { const vid = $('pv-video'); vid.addEventListener('loadedmetadata', () => { vid.currentTime = c.start; }, { once: true }); }
}
function renderCaptionList() {
  $('ed-captions').replaceChildren(...ed.captions.map((l, i) => el('li', {}, el('time', { text: clock(l.start) }), el('input', { value: l.text, maxlength: '120', 'aria-label': `Caption at ${clock(l.start)}`, oninput: (e) => { ed.captions[i].text = e.target.value; ed.edited = true; updatePreview(currentT()); } }))));
}
function currentT() { const vid = $('pv-video'); return vid.src && !$('pv-video').hidden ? vid.currentTime - ed.c.start : ed.previewT ?? 0; }
function updatePreview(t) {
  const style = radio('edstyle') ?? ed.c.style;
  const framing = radio('framing') ?? 'fill';
  const x = Number($('ed-x').value);
  $('frame').classList.toggle('fit', framing === 'fit');
  for (const m of [$('pv-video'), $('pv-img')]) m.style.objectPosition = `${x * 100}% 50%`;
  $('ed-x-row').hidden = framing === 'fit';
  $('pv-handle').textContent = S.settings.handle;
  const line = ed.captions.find((l) => t >= l.start && t < l.end);
  const cap = $('pv-cap');
  cap.className = `cap ${style}`;
  cap.style.setProperty('--cap-acc', S.settings.accent);
  cap.replaceChildren(line ? el('span', { text: line.text }) : '');
  $('pv-time').textContent = `${clock(Math.max(0, t))} of ${clock(ed.c.end - ed.c.start)}`;
}
$('ed-x').addEventListener('input', () => updatePreview(currentT()));
$('editor').addEventListener('change', (e) => { if (e.target.name === 'framing' || e.target.name === 'edstyle') updatePreview(currentT()); });
$('pv-video').addEventListener('timeupdate', () => {
  if (!ed) return;
  const vid = $('pv-video');
  if (vid.currentTime >= ed.c.end) { vid.pause(); vid.currentTime = ed.c.start; }
  updatePreview(vid.currentTime - ed.c.start);
});
$('pv-play').addEventListener('click', () => {
  const vid = $('pv-video');
  if (vid.src) {
    if (!vid.paused) { vid.pause(); return; }
    if (vid.currentTime < ed.c.start || vid.currentTime >= ed.c.end) vid.currentTime = ed.c.start;
    vid.play().catch(() => toast('Your browser wouldn\'t play this video. The clip will still render.'));
    return;
  }
  // The demo has no video: step through the captions over a still.
  clearInterval(playTimer);
  ed.previewT = 0;
  const len = ed.c.end - ed.c.start;
  playTimer = setInterval(() => { ed.previewT += 0.1; if (ed.previewT >= len) { clearInterval(playTimer); ed.previewT = 0; } updatePreview(ed.previewT); }, 100);
});
for (const b of document.querySelectorAll('[data-nudge]')) {
  b.addEventListener('click', () => {
    const [which, by] = b.dataset.nudge.split(':');
    const input = $(which === 'start' ? 'ed-start' : 'ed-end');
    const t = readClock(input.value);
    if (Number.isNaN(t)) return;
    const n = Math.max(0, Math.min(ed.v.duration, t + Number(by)));
    input.value = stamp(n);
  });
}
async function saveEditor() {
  const start = readClock($('ed-start').value);
  const end = readClock($('ed-end').value);
  if (Number.isNaN(start) || Number.isNaN(end)) { showError('editor-error', 'Write the times like 12:04 or 12:04.5.'); return null; }
  const body = { title: $('ed-title').value, start, end, style: radio('edstyle'), framing: radio('framing'), x: Number($('ed-x').value) };
  const redo = Math.abs(start - ed.c.start) > 0.001 || Math.abs(end - ed.c.end) > 0.001 || body.style !== ed.c.style;
  if (ed.edited && !redo) body.captions = ed.captions;
  if (ed.edited && redo && !confirm('Changing the times or caption style writes the captions again, so your word fixes will be lost. Go ahead?')) return null;
  try { const { clip } = await api.saveClip(ed.c.id, body); showError('editor-error', ''); return clip; } catch (e) { showError('editor-error', e.message); return null; }
}
$('editor-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = await saveEditor();
  if (!c) return;
  closeEditor();
  await refresh();
  toast('Clip saved.');
});
$('ed-save-render').addEventListener('click', async () => {
  const c = await saveEditor();
  if (!c) return;
  closeEditor();
  await doRender(c);
});
function closeEditor() { clearInterval(playTimer); $('pv-video').pause?.(); $('editor').close(); ed = null; }
$('editor-close').addEventListener('click', closeEditor);

// ----- settings -----
function renderSettings() {
  if (document.activeElement && $('settings-form').contains(document.activeElement)) return;
  const st = S.settings;
  $('key').disabled = st.keyFromServer;
  $('key').value = '';
  $('key').placeholder = st.keyFromServer ? 'Set on the server' : st.hasKey ? 'Saved. Type a new one to replace it.' : 'Paste your OpenAI key';
  $('key-saved').hidden = !st.hasKey;
  $('key-remove-row').hidden = !st.hasKey || st.keyFromServer;
  $('transcribe-model').value = st.transcribeModel;
  $('suggest-model').value = st.suggestModel;
  $('language').value = st.language;
  $('monthly-minutes').value = st.monthlyMinutes;
  $('monthly-suggestions').value = st.monthlySuggestions;
  $('left-detail').textContent = `This month: ${st.left.minutes} transcribing minutes and ${st.left.suggestions} suggestion runs left.`;
  styleRadios($('style-default'), 'defstyle', st.style);
  $('accent').value = st.accent;
  $('handle').value = st.handle;
  $('max-upload').value = st.maxUploadMB;
}
$('key-remove').addEventListener('click', async () => { try { await api.saveSettings({ openaiKey: null }); await refresh(); toast('Key removed.'); } catch (e) { toast(e.message); } });
$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { transcribeModel: $('transcribe-model').value, suggestModel: $('suggest-model').value, language: $('language').value, monthlyMinutes: Number($('monthly-minutes').value), monthlySuggestions: Number($('monthly-suggestions').value), style: radio('defstyle'), accent: $('accent').value, handle: $('handle').value, maxUploadMB: Number($('max-upload').value) };
  if ($('key').value.trim()) body.openaiKey = $('key').value.trim();
  try { await api.saveSettings(body); showError('settings-error', ''); document.activeElement?.blur(); await refresh(); toast('Settings saved.'); } catch (err) { showError('settings-error', err.message); }
});

if (DEMO) $('demo-bar').hidden = false;
refresh();
