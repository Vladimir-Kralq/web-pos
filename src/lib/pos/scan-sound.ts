export function prepareScanSound(context: AudioContext | null) {
  try {
    const audio = context ?? new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    return audio;
  } catch {
    return null;
  }
}

export function playScanSound(audio: AudioContext | null, success: boolean) {
  if (audio?.state !== "running") return;
  const start = audio.currentTime;
  const end = start + (success ? 0.11 : 0.18);
  const tone = audio.createOscillator();
  const volume = audio.createGain();

  tone.frequency.setValueAtTime(success ? 740 : 300, start);
  tone.frequency.setValueAtTime(success ? 1040 : 190, start + 0.06);
  volume.gain.setValueAtTime(0.09, start);
  volume.gain.exponentialRampToValueAtTime(0.001, end);
  tone.connect(volume).connect(audio.destination);
  tone.start(start);
  tone.stop(end);
}
