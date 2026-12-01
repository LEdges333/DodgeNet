import { getSetting, setSetting } from './settings';

// The microphones and speakers of this computer, and the choice of the person (see services/settings.js).

export const outputSelectionSupported = () =>
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

// { inputs, outputs, named }: `named` is false while the browser hides the names of the devices
// (it shows them only after the person has allowed access to the microphone once).
export async function listAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [], cameras: [], named: false };
  const all = await navigator.mediaDevices.enumerateDevices();
  const inputs = all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  const cameras = all.filter((d) => d.kind === 'videoinput');
  const outputs = all.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications');
  return { inputs, outputs, cameras, named: inputs.some((d) => d.label) };
}

// The device the person chose, as it is called TODAY. 'input' or 'output'. "" means the system default.
// Some browsers (Safari, Firefox in its privacy modes) give devices new ids from time to time. So the name of the
// chosen device is kept as well: when the id has disappeared, the device with the same name is looked for, and the
// stored id is renewed. A device that is simply not connected today gives "": the default is used, and the choice
// is kept for the day it is back.
export async function resolveDevice(kind) {
  // kind: 'input' and 'output' are the microphone and the speakers, 'camera' is the camera
  const key = kind === 'camera' ? 'video-input' : `audio-${kind}`;
  const id = getSetting(key);
  if (!id) return '';
  try {
    const { inputs, outputs, cameras } = await listAudioDevices();
    const list = kind === 'input' ? inputs : kind === 'output' ? outputs : cameras;
    if (list.some((d) => d.deviceId === id)) return id;
    const label = getSetting(`${key}-label`);
    const same = label ? list.find((d) => d.label === label) : null;
    if (same) {
      setSetting(key, same.deviceId);
      return same.deviceId;
    }
    return '';
  } catch {
    return id;   // the list is not available: try the stored id, the browser falls back to the default if it is wrong
  }
}

// Remembers a choice from the settings (the id and the name). `device` is null for "System default".
export function chooseDevice(kind, device) {
  const key = kind === 'camera' ? 'video-input' : `audio-${kind}`;
  setSetting(key, device ? device.deviceId : '');
  setSetting(`${key}-label`, device ? device.label : '');
}

// What to ask the browser for when the camera is opened (a call with video, the camera test in the settings).
export async function cameraConstraints() {
  const device = await resolveDevice('camera');
  return {
    video: {
      ...(device ? { deviceId: { ideal: device } } : {}),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    },
  };
}

// What to ask the browser for when the microphone is opened. "ideal": if the chosen device is not plugged in
// today, the system default is used instead of an error.
export async function microphoneConstraints() {
  const device = await resolveDevice('input');
  return {
    audio: {
      ...(device ? { deviceId: { ideal: device } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  };
}

// Sends the sound of a player (<audio>) to the speakers that the person chose.
export async function applyOutputDevice(element) {
  const device = await resolveDevice('output');
  if (device && typeof element.setSinkId === 'function') {
    try {
      await element.setSinkId(device);
    } catch (error) {
      console.warn('[audio] cannot use the chosen speakers:', error);   // the system default stays
    }
  }
}

// Opens the microphone once and closes it again: after that the browser shows the names of the devices.
export async function askForMicrophoneAccess() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((track) => track.stop());
}
