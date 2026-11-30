const path = require('node:path');
const { runTool } = require('./media-library.cjs');

// Reuse real PCM/MP3 fixtures without requiring encoders omitted from the shipped tools.
async function writeAudioFixture(file, duration = 3) {
  const source = path.extname(file) === '.wav'
    ? path.join(__dirname, '../public/sounds/dono-complete.wav')
    : path.join(__dirname, 'fixtures/dubbing.mp3');
  await runTool('ffmpeg', ['-v', 'error', '-stream_loop', '-1', '-i', source, '-t', String(duration), '-c:a', 'copy', file]);
}

module.exports = { writeAudioFixture };
