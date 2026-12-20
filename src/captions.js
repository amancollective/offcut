// Transcripts and captions: reading SRT and VTT files, turning a transcript into
// caption lines for a clip, and writing the captions that are burned into a clip
// (ASS, the format ffmpeg's subtitle renderer reads) and SRT files.
//
// A transcript is { segments: [{ start, end, text }], words: [{ w, s, e }] }, in seconds.

export const STYLES = {
  bold: { name: 'Bold', maxWords: 3, maxChars: 16, lines: 1, upper: true },
  boxed: { name: 'Boxed', maxWords: 8, maxChars: 26, lines: 2, upper: false },
  minimal: { name: 'Minimal', maxWords: 12, maxChars: 34, lines: 2, upper: false },
};

const clean = (s) => String(s ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const round = (n) => Math.round(n * 1000) / 1000;

function parseStamp(s) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(s.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

/** Reads an SRT or VTT file into segments. Throws on anything else. */
export function parseCaptions(text) {
  const src = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const segments = [];
  for (const block of src.split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = parseStamp(a);
    const end = parseStamp(String(b).trim().split(/\s+/)[0]);
    const body = clean(lines.slice(i + 1).join(' '));
    if (start == null || end == null || end <= start || !body) continue;
    segments.push({ start: round(start), end: round(end), text: body });
  }
  if (!segments.length) throw new Error('That isn\'t an SRT or VTT captions file, or it has no captions in it.');
  segments.sort((x, y) => x.start - y.start);
  return segments;
}

/** Word timings for segments that only have a start and end: each word gets a share of the time by its length. */
export function wordsFromSegments(segments) {
  const words = [];
  for (const seg of segments) {
    const parts = seg.text.split(' ').filter(Boolean);
    const total = parts.reduce((n, p) => n + p.length + 1, 0);
    let t = seg.start;
    for (const p of parts) {
      const d = ((seg.end - seg.start) * (p.length + 1)) / total;
      words.push({ w: p, s: round(t), e: round(t + d) });
      t += d;
    }
  }
  return words;
}

/** A transcript from OpenAI's verbose JSON (segments and words), with times moved by offset. */
export function fromOpenAI(json, offset = 0) {
  const segments = (json.segments ?? []).map((s) => ({ start: round(s.start + offset), end: round(s.end + offset), text: clean(s.text) })).filter((s) => s.text && s.end > s.start);
  let words = (json.words ?? []).map((w) => ({ w: clean(w.word), s: round(w.start + offset), e: round(w.end + offset) })).filter((w) => w.w);
  if (!words.length) words = wordsFromSegments(segments);
  return { segments, words };
}

export function joinTranscripts(parts) {
  return { segments: parts.flatMap((p) => p.segments), words: parts.flatMap((p) => p.words) };
}

/** Caption lines for a clip, with times from the clip's start. */
export function captionLines(transcript, start, end, style = 'bold') {
  const st = STYLES[style] ?? STYLES.bold;
  const words = transcript.words.filter((w) => w.e > start + 0.05 && w.s < end - 0.05);
  const lines = [];
  let cur = null;
  const push = () => { if (cur) lines.push(cur); cur = null; };
  for (const w of words) {
    const text = w.w;
    const tooLong = cur && (cur.n >= st.maxWords || (cur.text + ' ' + text).length > st.maxChars * st.lines);
    const pause = cur && w.s - cur.end > 0.6;
    if (tooLong || pause) push();
    if (!cur) cur = { start: Math.max(w.s, start), end: w.e, text, n: 1 };
    else { cur.text += ` ${text}`; cur.end = w.e; cur.n++; }
    if (/[.!?]$/.test(text) && cur.n >= 2) push();
  }
  push();
  return lines.map((l, i) => ({
    start: round(Math.max(0, l.start - start)),
    end: round(Math.min(end, Math.max(l.end, lines[i + 1] ? Math.min(lines[i + 1].start, l.end + 0.4) : l.end + 0.4)) - start),
    text: l.text,
  })).filter((l) => l.end > l.start);
}

/** The transcript's text between two times, for a clip's title or a quick look. */
export function textBetween(transcript, start, end) {
  return transcript.words.filter((w) => w.e > start && w.s < end).map((w) => w.w).join(' ');
}

function assTime(t) {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}
/** #RRGGBB to ASS's &HAABBGGRR. */
function assColour(hex, alpha = 0) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex) ?? [null, 'FF4A2E'];
  const [r, g, b] = [m[1].slice(0, 2), m[1].slice(2, 4), m[1].slice(4, 6)];
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${b}${g}${r}`.toUpperCase();
}
/** Text that can't change ASS formatting: braces start override codes and backslashes start escapes. */
const assText = (s) => String(s).replace(/\\/g, '/').replace(/[{}]/g, (c) => (c === '{' ? '(' : ')')).replace(/\n/g, ' ');

function wrap(text, maxChars, maxLines) {
  if (maxLines < 2 || text.length <= maxChars) return text;
  const words = text.split(' ');
  let best = text;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const diff = Math.abs(a.length - b.length);
    if (diff < bestDiff) { bestDiff = diff; best = `${a}\\N${b}`; }
  }
  return best;
}

/** The burned-in captions for a 1080 by 1920 clip. */
export function toAss(lines, { style = 'bold', accent = '#FF4A2E', handle = '', font = 'Offcut Captions', width = 1080, height = 1920 } = {}) {
  const st = STYLES[style] ?? STYLES.bold;
  const white = '&H00FFFFFF';
  const black = '&H00000000';
  const styles = {
    bold: `Style: Cap,${font},96,${white},${white},${black},&H80000000,0,0,0,0,100,100,0,0,1,7,3,2,80,80,560,1`,
    boxed: `Style: Cap,${font},64,${white},${white},${assColour(accent)},${assColour(accent)},0,0,0,0,100,100,0,0,3,18,0,2,110,110,520,1`,
    minimal: `Style: Cap,${font},56,${white},${white},${black},&H64000000,0,0,0,0,100,100,0,0,1,2,2,2,110,110,300,1`,
  };
  const out = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styles[style] ?? styles.bold,
    `Style: Handle,${font},52,${white},${white},${black},&H80000000,0,0,0,0,100,100,1,0,1,3,2,8,60,60,140,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const last = lines.reduce((m, l) => Math.max(m, l.end), 0);
  if (handle) out.push(`Dialogue: 0,${assTime(0)},${assTime(last + 1)},Handle,,0,0,0,,${assText(handle)}`);
  for (const l of lines) {
    let text = assText(st.upper ? l.text.toUpperCase() : l.text);
    text = wrap(text, st.maxChars, st.lines);
    out.push(`Dialogue: 1,${assTime(l.start)},${assTime(l.end)},Cap,,0,0,0,,${text}`);
  }
  return out.join('\n') + '\n';
}

function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}
export function toSrt(lines) {
  return lines.map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${l.text}\n`).join('\n');
}
