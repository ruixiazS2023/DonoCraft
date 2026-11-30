let chime: HTMLAudioElement | undefined;

// One local, short cue. Closely spaced completions share a cue rather than piling up audio.
export async function playCompletionSound(): Promise<boolean> {
  try {
    chime ??= new Audio('/sounds/dono-complete.wav');
    if (!chime.paused) return true;
    chime.currentTime = 0;
    await chime.play();
    return true;
  } catch { return false; }
}
