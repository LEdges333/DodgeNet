import { useSyncExternalStore } from 'react';

// Personal settings of this browser (device choice, notifications). They are kept in localStorage, on this device only:
// a microphone of one computer means nothing on another.

const PREFIX = 'setting:';

export const DEFAULTS = {
  'notify-desktop': 'off',     // "on" | "off": pop-up notifications (also needs the browser's permission)
  'notify-sound': 'on',        // "on" | "off"
  'notify-preview': 'off',     // "on" | "off": show the text of a message in a notification
  'audio-input': '',           // device id of the microphone; "" = the system default
  'audio-input-label': '',     // its name: some browsers change device ids between sessions, the name finds it again
  'audio-output': '',          // device id of the speakers; "" = the system default
  'audio-output-label': '',
  'video-input': '',           // device id of the camera; "" = the system default
  'video-input-label': '',
  'call-relay-only': 'off',    // "on": calls go only through a relay (TURN), so the other person never sees my address
};

const listeners = new Set();

export function getSetting(key) {
  try {
    return localStorage.getItem(PREFIX + key) ?? DEFAULTS[key];
  } catch {
    return DEFAULTS[key];
  }
}

export function setSetting(key, value) {
  try {
    if (value === DEFAULTS[key]) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, value);
  } catch {
    // localStorage may be unavailable: the setting then lasts until the page is closed
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  // the same setting changed in another tab
  const onStorage = (event) => { if (event.key?.startsWith(PREFIX)) listener(); };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

// A React hook: the component is drawn again when the setting changes (here or in another tab).
export function useSetting(key) {
  return useSyncExternalStore(subscribe, () => getSetting(key));
}
