const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { playCompletionSound } = require('../app/lib/completion-sound.ts');

test('local completion cue decodes as short PCM WAV, with headroom and a quiet ending', () => {
  const wav = fs.readFileSync(path.join(__dirname, '../public/sounds/dono-complete.wav'));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  const pcm = wav.subarray(44);
  assert.equal(pcm.length, wav.readUInt32LE(40));
  const duration = pcm.length / (wav.readUInt32LE(24) * 2);
  assert.ok(duration > 0.5 && duration < 0.8);
  const samples = Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2));
  const peak = Math.max(...samples.map(Math.abs));
  assert.ok(peak > 1000 && peak < 8000);
  assert.ok(samples.slice(-100).every(sample => Math.abs(sample) < 20));
});

test('playback failures are handled and closely spaced cues do not overlap', async t => {
  const original = globalThis.Audio;
  t.after(() => { globalThis.Audio = original; });
  let playing = false, fail = false, calls = 0;
  globalThis.Audio = class {
    constructor(src) { assert.equal(src, '/sounds/dono-complete.wav'); }
    get paused() { return !playing; }
    async play() { calls++; if (fail) throw Error('no device'); playing = true; }
  };
  assert.equal(await playCompletionSound(), true);
  assert.equal(await playCompletionSound(), true);
  assert.equal(calls, 1);
  playing = false; fail = true;
  assert.equal(await playCompletionSound(), false);
  fail = false;
  assert.equal(await playCompletionSound(), true);
  assert.equal(calls, 3);
});
