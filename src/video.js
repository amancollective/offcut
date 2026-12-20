// Video through ffmpeg: what a file is, its audio for transcribing (in pieces small
// enough to send), a still frame, and a finished vertical clip with captions.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FONTS_DIR = path.join(here, '..', 'assets', 'fonts');

export function run(bin, args, { input, timeoutMs = 6 * 3600e3 } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${bin} stopped: ${err.trim().split('\n').slice(-2).join(' ') || `code ${code}`}`));
    });
    p.stdin.on('error', () => {});
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

let ffmpegOk;
export async function hasFfmpeg() {
  if (ffmpegOk === undefined) ffmpegOk = await run('ffmpeg', ['-hide_banner', '-version']).then(() => true, () => false);
  return ffmpegOk;
}

/** Duration, size and whether there is sound. Throws if it isn't a video ffmpeg can read. */
export async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out.toString('utf8'));
  const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = (j.streams ?? []).find((s) => s.codec_type === 'audio');
  const duration = Number(j.format?.duration ?? v?.duration ?? 0);
  if (!a && !v) throw new Error('No video or sound in it.');
  let width = Number(v?.width ?? 0);
  let height = Number(v?.height ?? 0);
  const rot = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0));
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  return { duration: Math.round(duration * 1000) / 1000, width, height, video: Boolean(v), audio: Boolean(a) };
}

/**
 * The sound as small mono MP3 pieces, each under OpenAI's 25 MB limit.
 * At 32 kbit/s, 20 minutes is about 4.8 MB. Returns [{ file, offset }].
 */
export async function audioPieces(file, dir, duration, pieceSeconds = 1200) {
  fs.mkdirSync(dir, { recursive: true });
  const pieces = [];
  for (let offset = 0, i = 0; offset < duration; offset += pieceSeconds, i++) {
    const out = path.join(dir, `piece-${i}.mp3`);
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(offset), '-t', String(pieceSeconds), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'mp3', out]);
    if (fs.statSync(out).size > 1000) pieces.push({ file: out, offset });
  }
  return pieces;
}

/** A JPEG of one frame, 360 pixels wide. */
export async function still(file, at = 1) {
  return run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1']);
}

const escPath = (s) => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

/**
 * The filter that makes a 1080 by 1920 frame. fill: crop the middle (or the
 * part at x, 0 to 1 across); fit: the whole picture on a blurred copy of itself.
 */
export function frameFilter({ framing = 'fill', x = 0.5, width = 1080, height = 1920 } = {}) {
  const px = Math.min(1, Math.max(0, Number(x) || 0));
  if (framing === 'fit') {
    return `split=2[bg][fg];[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=24:2,eq=brightness=-0.08[b];[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease[f];[b][f]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  }
  return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:(in_w-${width})*${px.toFixed(3)}:(in_h-${height})/2,setsar=1`;
}

/** Renders one clip: cut, framed vertically, captions burned in, ready for TikTok, Reels and Shorts. */
export async function renderClip({ input, out, start, end, framing, x, assFile, hasVideo = true, fontsDir = FONTS_DIR }) {
  const dur = Math.max(0.5, end - start);
  const subs = assFile ? `,subtitles=filename='${escPath(assFile)}':fontsdir='${escPath(fontsDir)}'` : '';
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-t', String(dur), '-i', input];
  if (hasVideo) {
    args.push('-filter_complex', `[0:v]${frameFilter({ framing, x })}${subs}[v]`, '-map', '[v]', '-map', '0:a?');
  } else {
    // Sound only (a podcast file): a plain background with the captions.
    args.push('-f', 'lavfi', '-t', String(dur), '-i', 'color=c=0x1A1A1A:s=1080x1920:r=30', '-filter_complex', `[1:v]null${subs}[v]`, '-map', '[v]', '-map', '0:a');
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', '-shortest', out);
  await run('ffmpeg', args);
  return out;
}
