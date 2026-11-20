import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting, setSetting } from '../../services/settings';
import { notificationPermission, requestNotificationPermission, showNotification } from '../../services/notifications';
import { playMessageSound } from '../../services/audioContext';
import SettingSwitch from './SettingSwitch';
import '../../App.css';

function NotificationSettings() {
  const { t } = useTranslation();
  const desktop = useSetting('notify-desktop') === 'on';
  const sound = useSetting('notify-sound') === 'on';
  const preview = useSetting('notify-preview') === 'on';
  const [permission, setPermission] = useState(notificationPermission);

  // The person may change the permission in the browser's own settings: look again when the page is back in front.
  useEffect(() => {
    const look = () => setPermission(notificationPermission());
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);

  // Turning the pop-ups on asks the browser for permission first (this must happen on the click itself).
  const toggleDesktop = async (wanted) => {
    if (!wanted) {
      setSetting('notify-desktop', 'off');
      return;
    }
    const result = permission === 'granted' ? 'granted' : await requestNotificationPermission();
    setPermission(result);
    setSetting('notify-desktop', result === 'granted' ? 'on' : 'off');
  };

  const sendTest = async () => {
    let current = permission;
    if (current === 'default') {
      current = await requestNotificationPermission();
      setPermission(current);
    }
    if (sound) playMessageSound();
    if (current === 'granted') {
      showNotification('DodgeNet', { body: t('settings.notifications.testBody'), tag: 'test' });
    }
  };

  return (
    <div>
      <SettingSwitch
        label={t('settings.notifications.desktop')}
        help={t('settings.notifications.desktopHelp')}
        checked={desktop && permission === 'granted'}
        disabled={permission === 'unsupported' || permission === 'denied'}
        onChange={toggleDesktop}
      />
      <p className={`settings-status status-${permission}`} role="status">{t(`settings.notifications.status.${permission}`)}</p>

      <SettingSwitch
        label={t('settings.notifications.sound')}
        help={t('settings.notifications.soundHelp')}
        checked={sound}
        onChange={(on) => setSetting('notify-sound', on ? 'on' : 'off')}
      />
      <SettingSwitch
        label={t('settings.notifications.preview')}
        help={t('settings.notifications.previewHelp')}
        checked={preview}
        onChange={(on) => setSetting('notify-preview', on ? 'on' : 'off')}
      />

      <div className="settings-test">
        <button type="button" className="settings-button secondary" onClick={sendTest}>{t('settings.notifications.test')}</button>
      </div>
    </div>
  );
}

export default NotificationSettings;
