// Whether somebody is signed in is kept in localStorage (the token). The screens have to be told when that changes: App
// shows either the sign-in screens or the messenger, and nothing else would draw it again. Without this the page stayed on
// the sign-in screens after a sign-in (and on the messenger after a sign-out) until it was loaded again.
const CHANGED = 'dodgenet-auth-changed';

export const isSignedIn = () => Boolean(localStorage.getItem('token'));

// Call it after the token was saved or removed.
export function notifyAuthChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED));
}

// For useSyncExternalStore. A sign-in or a sign-out in ANOTHER tab arrives as a "storage" event.
export function subscribeAuth(callback) {
  window.addEventListener(CHANGED, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(CHANGED, callback);
    window.removeEventListener('storage', callback);
  };
}
