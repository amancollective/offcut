import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCaptions, wordsFromSegments, fromOpenAI, captionLines, toAss, toSrt, textBetween } from '../src/captions.js';

const SRT = `1
00:00:01,000 --> 00:00:03,500
Start before you feel ready.

2
00:00:03,600 --> 00:00:05,000
<i>Nobody</i> ever feels ready.
`;
const VTT = `WEBVTT

00:01.000 --> 00:03.500 align:start
Start before you feel ready.

00:03.600 --> 00:05.000
Nobody ever feels ready.
`;

test('SRT and VTT files read the same', () => {
  const a = parseCaptions(SRT);
  const b = parseCaptions(VTT);
  assert.deepEqual(a, b);
  assert.deepEqual(a[1], { start: 3.6, end: 5, text: 'Nobody ever feels ready.' });
  assert.throws(() => parseCaptions('hello there'), /SRT or VTT/);
});

test('word times are shared out across a segment', () => {
  const w = wordsFromSegments([{ start: 0, end: 2, text: 'ab cd' }]);
  assert.equal(w.length, 2);
  assert.equal(w[0].s, 0);
  assert.equal(w[1].e, 2);
});

test('OpenAI transcripts move by the chunk\'s offset', () => {
  const t = fromOpenAI({ segments: [{ start: 1, end: 2, text: ' Hi there. ' }], words: [{ word: 'Hi', start: 1, end: 1.4 }, { word: 'there.', start: 1.4, end: 2 }] }, 600);
  assert.deepEqual(t.segments, [{ start: 601, end: 602, text: 'Hi there.' }]);
  assert.deepEqual(t.words[1], { w: 'there.', s: 601.4, e: 602 });
});

test('caption lines are timed from the clip\'s start and break at sentences', () => {
  const tr = { segments: parseCaptions(SRT), words: wordsFromSegments(parseCaptions(SRT)) };
  const bold = captionLines(tr, 1, 5, 'bold');
  assert.ok(bold.every((l) => l.text.split(' ').length <= 3));
  assert.equal(bold[0].start, 0);
  assert.ok(bold.at(-1).end <= 4);
  assert.ok(bold.some((l) => l.text.endsWith('ready.')));
  const minimal = captionLines(tr, 1, 5, 'minimal');
  assert.deepEqual(minimal.map((l) => l.text), ['Start before you feel ready.', 'Nobody ever feels ready.']);
  assert.equal(textBetween(tr, 3.6, 5), 'Nobody ever feels ready.');
});

test('the burned-in captions can\'t be turned into ASS commands', () => {
  const ass = toAss([{ start: 0, end: 1.5, text: 'a {\\pos(0,0)} trick' }], { style: 'boxed', accent: '#00AAFF', handle: '@show' });
  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /Dialogue: 1,0:00:00.00,0:00:01.50,Cap,,0,0,0,,a \(\/pos\(0,0\)\) trick/);
  assert.match(ass, /&H00FFAA00/); // the accent, as blue-green-red
  assert.match(ass, /Handle,,0,0,0,,@show/);
  assert.match(toAss([{ start: 0, end: 1, text: 'loud' }], { style: 'bold' }), /,,LOUD/);
});

test('SRT out', () => {
  assert.equal(toSrt([{ start: 0, end: 1.25, text: 'One' }, { start: 61, end: 62, text: 'Two' }]), '1\n00:00:00,000 --> 00:00:01,250\nOne\n\n2\n00:01:01,000 --> 00:01:02,000\nTwo\n');
});
