// Original Dono cues, rebuilt with Node stdlib only; no third-party recordings or samples.
const fs = require('node:fs');
const path = require('node:path');
const sampleRate = 22050;
const cues = [
  { output: 'public/sounds/dono-complete.wav', duration: 0.7, glide: 0.12, fm: 0.15,
    notes: [[0, 587.33, 0.08, 0.085], [0.135, 880, 0.07, 0.09], [0.27, 1174.66, 0.022, 0.065]] },
  { output: 'assets/sounds/completion/02-light-sprite.wav', duration: 0.75, glide: 0.035, fm: 0.035,
    notes: [[0, 783.99, 0.05, 0.095], [0.105, 987.77, 0.048, 0.09], [0.23, 1174.66, 0.038, 0.1], [0.31, 1567.98, 0.009, 0.08]] },
  { output: 'assets/sounds/completion/03-little-robot.wav', duration: 0.68, glide: -0.24, fm: 0.65,
    notes: [[0, 415.3, 0.075, 0.075], [0.14, 622.25, 0.062, 0.085], [0.255, 830.61, 0.017, 0.065]] },
];
for (const cue of cues) {
  const samples = Math.round(sampleRate * cue.duration);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const time = i / sampleRate;
    let value = 0;
    for (const [start, frequency, amplitude, decay] of cue.notes) {
      const age = time - start;
      if (age < 0 || age >= 0.48) continue;
      const attack = Math.sin(Math.min(1, age / 0.018) * Math.PI / 2) ** 2;
      const fade = Math.min(1, (0.48 - age) / 0.06);
      const envelope = attack * fade * Math.exp(-age / decay);
      // Small pitch motion and fading FM color provide a soft digital voice rather than an alert beep.
      const phase = 2 * Math.PI * frequency * (age - cue.glide * 0.022 * (1 - Math.exp(-age / 0.022)));
      const color = cue.fm * Math.sin(phase * 2.01) * Math.exp(-age / 0.1);
      value += amplitude * envelope * (Math.sin(phase + color) + 0.06 * Math.sin(2 * phase));
    }
    pcm.writeInt16LE(Math.round(value * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  const output = path.join(__dirname, '..', cue.output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, Buffer.concat([header, pcm]));
}
