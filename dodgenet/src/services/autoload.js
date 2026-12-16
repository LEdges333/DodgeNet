import { getSetting } from './settings';
import { isPowerSaving } from './power';

// What the app downloads without a tap: photos and sound (voice messages and sound files). Other files are never
// saved by themselves: saving a file to the disk is always the person's action.
//
// Two reasons stop the automatic download whatever the settings say:
//   - the power saving is on (services/power.js);
//   - the browser's data saver is on (navigator.connection.saveData, Chromium only; elsewhere it is simply false).

export const AUTOLOAD_LIMITS = ['never', '1', '5', 'always'];   // "1" and "5" are megabytes

export function dataSaverOn() {
  try {
    return navigator.connection?.saveData === true;
  } catch {
    return false;
  }
}

// "power" | "saver" | null
export function autoloadPausedBy() {
  if (isPowerSaving()) return 'power';
  if (dataSaverOn()) return 'saver';
  return null;
}

// kind: "images" | "audio"; size in bytes (it comes from the encrypted envelope, so it is known before the download)
export function shouldAutoload(kind, size) {
  if (autoloadPausedBy()) return false;
  const limit = getSetting(`autoload-${kind}`);
  if (limit === 'never') return false;
  if (limit === 'always') return true;
  return size <= Number(limit) * 1024 * 1024;
}
