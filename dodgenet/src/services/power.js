import { useSyncExternalStore } from 'react';
import { getSetting, subscribeSettings } from './settings';

// Power saving, like in Telegram: when it is on, the animations are off (and, later, the media are not downloaded by
// themselves). It is on when the person turned it on, or in the "auto" mode when the battery is low and not charging.
//
// The battery can be read only by Chromium browsers (navigator.getBattery); Firefox and Safari do not give it to a page,
// there the "auto" mode never switches on and the person can only choose "on" or "off".
//
// The result is written to <html data-motion="reduced|full"> and App.css reacts to it (the same way as for the theme).

export const LOW_BATTERY = 0.2;

const listeners = new Set();
let battery = null;                                          // BatteryManager, when the browser has one
let snapshot = { supported: false, level: null, charging: null };

function refreshSnapshot() {
  const next = battery
    ? { supported: true, level: battery.level, charging: battery.charging }
    : { supported: false, level: null, charging: null };
  // the same object while nothing changed: useSyncExternalStore needs it
  if (next.supported !== snapshot.supported || next.level !== snapshot.level || next.charging !== snapshot.charging) {
    snapshot = next;
  }
}

export function isPowerSaving() {
  const mode = getSetting('power-saving');
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return snapshot.supported && snapshot.charging === false && snapshot.level <= LOW_BATTERY;
}

function applyMotion() {
  const reduced = getSetting('animations') === 'off' || isPowerSaving();
  document.documentElement.dataset.motion = reduced ? 'reduced' : 'full';
}

function changed() {
  refreshSnapshot();
  applyMotion();
  listeners.forEach((listener) => listener());
}

// Called once, before React renders (main.jsx).
export function initPower() {
  applyMotion();
  subscribeSettings(changed);

  if (typeof navigator === 'undefined' || typeof navigator.getBattery !== 'function') return;
  navigator.getBattery()
    .then((manager) => {
      battery = manager;
      manager.addEventListener('levelchange', changed);
      manager.addEventListener('chargingchange', changed);
      changed();
    })
    .catch(() => {
      // the browser refused (a policy, an insecure page): the same as no battery information
    });
}

function subscribePower(listener) {
  listeners.add(listener);
  const unsubscribeSettings = subscribeSettings(listener);
  return () => {
    listeners.delete(listener);
    unsubscribeSettings();
  };
}

// React hooks: the component is drawn again when the battery or the settings change.
export function usePowerSaving() {
  return useSyncExternalStore(subscribePower, isPowerSaving);
}

export function useBattery() {
  return useSyncExternalStore(subscribePower, () => snapshot);
}
