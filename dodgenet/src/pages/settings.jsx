import React, { useState, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LANGUAGES, setLanguage } from '../i18n';
import { THEMES, getTheme, setTheme } from '../theme';
import KeyBackup from '../components/KeyBackup';
import AudioSettings from '../components/settings/AudioSettings';
import NotificationSettings from '../components/settings/NotificationSettings';
import CallSettings from '../components/settings/CallSettings';
import AccountSettings from '../components/settings/AccountSettings';
import PrivacySettings from '../components/settings/PrivacySettings';
import PowerSettings from '../components/settings/PowerSettings';
import DataSettings from '../components/settings/DataSettings';
import SettingSwitch from '../components/settings/SettingSwitch';
import { useSetting, setSetting } from '../services/settings';
import '../App.css';

function GeneralSettings() {
  const { t, i18n } = useTranslation();
  const [theme, setThemeState] = useState(getTheme);
  const spellcheck = useSetting('spellcheck') === 'on';

  const handleThemeChange = (e) => {
    setTheme(e.target.value);
    setThemeState(e.target.value);
  };

  return (
    <div>
      <div className="settings-row">
        <label htmlFor="language-select">{t('settings.language')}</label>
        <select id="language-select" className="settings-select" value={i18n.language} onChange={(e) => setLanguage(e.target.value)}>
          {LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>{lang.name}</option>
          ))}
        </select>
      </div>

      <div className="settings-row">
        <label htmlFor="theme-select">{t('settings.theme')}</label>
        <select id="theme-select" className="settings-select" value={theme} onChange={handleThemeChange}>
          {THEMES.map((name) => (
            <option key={name} value={name}>{t(`settings.themes.${name}`)}</option>
          ))}
        </select>
      </div>

      <SettingSwitch
        label={t('settings.spellcheck')}
        help={t('settings.spellcheckHelp')}
        checked={spellcheck}
        onChange={(on) => setSetting('spellcheck', on ? 'on' : 'off')}
      />
    </div>
  );
}

// Password and the encryption keys (backup file): these used to be at the bottom of one long page.
function SecuritySettings() {
  const { t } = useTranslation();
  return (
    <div>
      <div className="settings-row">
        <span>{t('settings.password')}</span>
        <Link className="settings-link" to="/change-password">{t('settings.changePassword')}</Link>
      </div>
      <KeyBackup />
    </div>
  );
}

// The settings are in sections (tabs). The open section is in the address (#audio), so it can be linked to and
// the Back button works as expected.
function Settings() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const tabRefs = useRef({});

  const isLoggedIn = Boolean(localStorage.getItem('token') && localStorage.getItem('activeUsername'));
  // Calls and the keys belong to the account that is logged in
  const tabs = [
    'general', ...(isLoggedIn ? ['account'] : []), 'audio', ...(isLoggedIn ? ['calls'] : []), 'notifications', 'data', 'power',
    ...(isLoggedIn ? ['privacy', 'security'] : []),
  ];
  const requested = location.hash.slice(1);
  const active = tabs.includes(requested) ? requested : 'general';

  const open = (name) => navigate({ hash: name === 'general' ? '' : `#${name}` }, { replace: true });

  // arrows, Home and End move between the tabs
  const onKeyDown = (event) => {
    const index = tabs.indexOf(active);
    let next = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    open(tabs[next]);
    tabRefs.current[tabs[next]]?.focus();
  };

  return (
    <div className="settings-page">
      <h2>{t('settings.title')}</h2>

      <div className="settings-tabs" role="tablist" aria-label={t('settings.title')} onKeyDown={onKeyDown}>
        {tabs.map((name) => (
          <button
            key={name}
            ref={(element) => { tabRefs.current[name] = element; }}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-selected={active === name}
            aria-controls={`panel-${name}`}
            tabIndex={active === name ? 0 : -1}
            className={`settings-tab${active === name ? ' active' : ''}`}
            onClick={() => open(name)}
          >
            {t(`settings.tabs.${name}`)}
          </button>
        ))}
      </div>

      <div className="settings-panel" role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`}>
        {active === 'general' && <GeneralSettings />}
        {active === 'audio' && <AudioSettings />}
        {active === 'account' && <AccountSettings />}
        {active === 'calls' && <CallSettings />}
        {active === 'privacy' && <PrivacySettings />}
        {active === 'notifications' && <NotificationSettings />}
        {active === 'data' && <DataSettings />}
        {active === 'power' && <PowerSettings />}
        {active === 'security' && <SecuritySettings />}
      </div>
    </div>
  );
}

export default Settings;
