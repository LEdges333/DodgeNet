import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { profilUser, updateAccount } from '../../services/api';
import '../../App.css';

// The name and the e-mail address of the account. The current password is needed for any change. The e-mail is only
// kept with the account (nothing is sent to it, there is no mail server).
function AccountSettings() {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(null);           // { username, email } as the server has them now
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState(null);       // { kind: 'ok' | 'error', text }
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    profilUser()
      .then((profile) => {
        if (!alive) return;
        setSaved({ username: profile.username, email: profile.email });
        setUsername(profile.username);
        setEmail(profile.email);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (!saved) return;
    const changes = {
      username: username.trim() !== saved.username ? username.trim() : undefined,
      email: email.trim() !== saved.email ? email.trim() : undefined,
    };
    if (changes.username === undefined && changes.email === undefined) {
      setMessage({ kind: 'ok', text: t('settings.account.nothingChanged') });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await updateAccount({ ...changes, currentPassword: password });
      setSaved(result);
      setUsername(result.username);
      setEmail(result.email);
      setPassword('');
      setMessage({ kind: 'ok', text: t('settings.account.saved') });
    } catch (error) {
      setMessage({ kind: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="account-form" onSubmit={submit}>
      <div className="settings-field">
        <label htmlFor="account-username">{t('settings.account.name')}</label>
        <input id="account-username" className="settings-input" value={username} onChange={(e) => setUsername(e.target.value)}
          autoComplete="username" maxLength={32} aria-describedby="account-name-rules" />
        <p className="settings-hint" id="account-name-rules">{t('settings.account.nameRules')}</p>
      </div>
      <div className="settings-field">
        <label htmlFor="account-email">{t('settings.account.email')}</label>
        <input id="account-email" className="settings-input" type="text" inputMode="email" value={email}
          onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={254} aria-describedby="account-email-note" />
        <p className="settings-hint" id="account-email-note">{t('settings.account.emailNote')}</p>
      </div>
      <div className="settings-field">
        <label htmlFor="account-password">{t('settings.account.password')}</label>
        <input id="account-password" className="settings-input" type="password" value={password}
          onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        <p className="settings-hint">{t('settings.account.passwordHelp')}</p>
      </div>
      <div className="settings-test">
        <button type="submit" className="settings-button" disabled={busy || !password || !saved}>{t('settings.account.save')}</button>
      </div>
      {message && <p className={message.kind === 'error' ? 'error-text' : 'success-text'} role="status">{message.text}</p>}
    </form>
  );
}

export default AccountSettings;
