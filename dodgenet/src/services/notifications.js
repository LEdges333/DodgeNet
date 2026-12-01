import i18n from '../i18n';
import { getSetting } from './settings';

// Pop-up notifications of the operating system, shown while this page is open but in the background.
// (Notifications of a closed page need a different mechanism, "push", which needs a server of the browser's maker
// to pass them; it is not used: it would reveal who writes to whom to a third party.)

export const notificationsSupported = () => typeof Notification !== 'undefined';

// 'granted' | 'denied' | 'default' | 'unsupported'
export const notificationPermission = () => (notificationsSupported() ? Notification.permission : 'unsupported');

export async function requestNotificationPermission() {
  if (!notificationsSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

// Whether a pop-up should be shown at all: switched on in the settings, and the browser allows it.
export const desktopNotificationsEnabled = () =>
  getSetting('notify-desktop') === 'on' && notificationPermission() === 'granted';

// Shows a notification. `onClick` is called when the person clicks it (the window is brought to the front first).
export function showNotification(title, { body, tag, onClick, requireInteraction = false } = {}) {
  if (notificationPermission() !== 'granted') return null;
  try {
    const notification = new Notification(title, {
      body,
      tag,                          // one notification per sender, not a pile of them
      icon: '/dodgenet-icon.svg',
      silent: true,                 // the sound is played by the app itself (and can be switched off there)
      requireInteraction,           // an incoming call stays on the screen until it is answered or dismissed
      lang: i18n.language,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
      onClick?.();
    };
    return notification;
  } catch (error) {
    // some mobile browsers only allow notifications through a service worker
    console.warn('[notifications] cannot show a notification:', error);
    return null;
  }
}
