// ONE audio context for the whole page. Browsers allow only a few (Chrome: 6) and free closed ones late, so every
// part of the app that needs sound processing shares this one: the level indicator of the recorder, the microphone
// test in the settings, the sound of a notification. It rests (is suspended) while nobody uses it.
import { resolveDevice } from './devices';

let context = null;
let users = 0;

export function getAudioContext() {
  if (typeof window.AudioContext === 'undefined') return null;
  if (!context || context.state === 'closed') {
    try {
      context = new window.AudioContext();
    } catch (error) {
      console.warn('[audio] cannot create an audio context:', error);
      context = null;
    }
  }
  return context;
}

// Whoever needs the context calls acquireAudio() and, when done, releaseAudio(). Returns the context or null.
export function acquireAudio() {
  const audio = getAudioContext();
  if (!audio) return null;
  users += 1;
  if (audio.state === 'suspended') audio.resume().catch(() => {});
  return audio;
}

export function releaseAudio() {
  users = Math.max(0, users - 1);
  if (users === 0) context?.suspend?.().catch(() => {});
}

// Plays a short sequence of notes through the speakers the person chose. A note is [frequency in Hz, seconds].
// Returns false when the browser does not allow it (for example nobody has touched the page yet: browsers keep
// pages silent until then).
export async function playNotes(notes, { volume = 0.12 } = {}) {
  const audio = acquireAudio();
  if (!audio) return false;
  try {
    if (audio.state !== 'running') await audio.resume();
    if (audio.state !== 'running') return false;
    const output = await resolveDevice('output');
    if (output && typeof audio.setSinkId === 'function') await audio.setSinkId(output).catch(() => {});

    let at = audio.currentTime + 0.02;
    for (const [frequency, seconds] of notes) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      // a quick fade in and out: without it each note starts and ends with a click
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(volume, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + seconds + 0.02);
      at += seconds * 0.9;
    }
    const total = (at - audio.currentTime) * 1000;
    setTimeout(releaseAudio, total + 100);
    return true;
  } catch (error) {
    console.warn('[audio] cannot play the sound:', error);
    releaseAudio();
    return false;
  }
}

// The sound of a new message: two short rising notes.
export const playMessageSound = () => playNotes([[880, 0.14], [1175, 0.2]]);
