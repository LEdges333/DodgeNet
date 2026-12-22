import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import i18n from '../i18n';
import { onEvent } from '../services/events';
import { getMessage, getGroupMessages } from '../services/api';
import { getSetting } from '../services/settings';
import { playMessageSound } from '../services/audioContext';
import { desktopNotificationsEnabled, showNotification } from '../services/notifications';
import { recentCallWith } from '../services/calls';
import { callLabel } from '../utils/callLabel';

const PREVIEW_LENGTH = 120;

// What a notification says when the person allowed the text in it. Null when it cannot be read.
async function previewOf(senderId, messageId) {
  try {
    const messages = await getMessage(senderId);
    const message = messages.find((m) => m.id === messageId) ?? messages.at(-1);
    if (!message || message.decrypt_failed || message.unsupported) return null;
    if (message.call) return callLabel(message.call, false, i18n.t);
    if (message.text) return message.text.length > PREVIEW_LENGTH ? `${message.text.slice(0, PREVIEW_LENGTH)}…` : message.text;
    const file = message.files?.[0];
    if (!file) return null;
    return file.kind === 'voice' ? i18n.t('notifications.voice') : `${i18n.t('notifications.attachment')}: ${file.name}`;
  } catch {
    return null;
  }
}

// The same for a message of a group.
async function groupPreviewOf(groupId, messageId) {
  try {
    const messages = await getGroupMessages(groupId);
    const message = messages.find((m) => m.id === messageId) ?? messages.at(-1);
    if (!message || message.decrypt_failed || message.unsupported) return null;
    if (message.text) return message.text.length > PREVIEW_LENGTH ? `${message.text.slice(0, PREVIEW_LENGTH)}?` : message.text;
    const file = message.files?.[0];
    if (!file) return null;
    return file.kind === 'voice' ? i18n.t('notifications.voice') : `${i18n.t('notifications.attachment')}: ${file.name}`;
  } catch {
    return null;
  }
}

const windowIsInFront = () => document.visibilityState === 'visible' && document.hasFocus();

// Reacts to new messages (events from the server):
//   - the chat of that person is open and in front: nothing, the message just appears;
//   - the window is in front but shows something else: a sound (if it is on);
//   - the window is in the background: a sound, a pop-up (if allowed) and a count in the tab title, "(2) DodgeNet".
function Notifier() {
  const location = useLocation();
  const navigate = useNavigate();
  const path = useRef(location.pathname);
  const unread = useRef(0);
  const baseTitle = useRef(document.title);

  useEffect(() => { path.current = location.pathname; }, [location.pathname]);

  useEffect(() => {
    const title = baseTitle.current;
    const showCount = () => {
      document.title = unread.current > 0 ? `(${unread.current}) ${title}` : title;
    };
    const seen = () => {
      if (unread.current > 0 && windowIsInFront()) {
        unread.current = 0;
        showCount();
      }
    };

    const offMessage = onEvent('message', async (event) => {
      const sender = String(event.from);
      // The record of a call that has just ended is not news: the person took part in the call, or was already rung
      // (and, if the window was in the background, already got a pop-up for the incoming call).
      if (recentCallWith(sender)) return;
      const front = windowIsInFront();
      if (front && path.current === `/chat/${sender}`) return;

      if (getSetting('notify-sound') === 'on') playMessageSound();
      if (front) return;

      unread.current += 1;
      showCount();
      if (desktopNotificationsEnabled()) {
        let body = i18n.t('notifications.newMessage');
        if (getSetting('notify-preview') === 'on') body = (await previewOf(sender, event.message_id)) ?? body;
        showNotification(event.from_username || 'DodgeNet', {
          body,
          tag: `message-${sender}`,
          onClick: () => navigate(`/chat/${sender}`),
        });
      }
    });

    // A message of a group: the same, the pop-up has the name of the group as its title and "who: text" as its text.
    const offGroupMessage = onEvent('group-message', async (event) => {
      const front = windowIsInFront();
      if (front && path.current === `/group/${event.group_id}`) return;

      if (getSetting('notify-sound') === 'on') playMessageSound();
      if (front) return;

      unread.current += 1;
      showCount();
      if (desktopNotificationsEnabled()) {
        let body = i18n.t('notifications.newMessage');
        if (getSetting('notify-preview') === 'on') {
          const text = await groupPreviewOf(event.group_id, event.message_id);
          if (text) body = `${event.from_username}: ${text}`;
        }
        showNotification(event.group_name || 'DodgeNet', {
          body,
          tag: `group-${event.group_id}`,
          onClick: () => navigate(`/group/${event.group_id}`),
        });
      }
    });

    window.addEventListener('focus', seen);
    document.addEventListener('visibilitychange', seen);
    return () => {
      offMessage();
      offGroupMessage();
      window.removeEventListener('focus', seen);
      document.removeEventListener('visibilitychange', seen);
      document.title = title;
    };
  }, [navigate]);

  return null;
}

export default Notifier;
