import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { getPrivacy, setPrivacy, unblockUser } from '../../services/api';
import '../../App.css';

// What each setting can be (the server accepts only these values; the first one is the default).
const GROUPS = [
  ['message', ['everyone', 'contacts']],
  ['add', ['everyone', 'nobody']],
  ['call', ['contacts', 'everyone', 'nobody']],
  ['photo', ['contacts', 'nobody']],
  ['group', ['contacts', 'everyone', 'nobody']],
];

// Who may write to me, add me, call me, see my photo, add me to groups; and the people I blocked. Every choice is saved at once.
// "My contacts" means the people I added (a contact is an entry in my own list), not the people who added me.
// A refused person is never told why (see the backend), so these settings do not give anything away.
function PrivacySettings() {
  const { t } = useTranslation();
  const [state, setState] = useState(null);          // { message, add, call, photo, group, blocked }
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    getPrivacy().then((value) => { if (alive) setState(value); }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, []);

  const choose = async (key, value) => {
    setError(null);
    setState((current) => ({ ...current, [key]: value }));            // shown at once, confirmed by the server below
    try {
      setState(await setPrivacy({ [key]: value }));
    } catch (e) {
      setError(e.message);
      getPrivacy().then(setState).catch(() => {});                    // show what the server really has
    }
  };

  const unblock = async (userId) => {
    setError(null);
    try {
      setState(await unblockUser(userId));
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className="privacy-settings">
      {GROUPS.map(([key, values]) => (
        <fieldset className="privacy-group" key={key} disabled={!state}>
          <legend>{t(`settings.privacy.${key}.title`)}</legend>
          {values.map((value) => (
            <label className="privacy-option" key={value}>
              <input type="radio" name={`privacy-${key}`} value={value} checked={state?.[key] === value} onChange={() => choose(key, value)} />
              <span>{t(`settings.privacy.${key}.${value}`)}</span>
            </label>
          ))}
        </fieldset>
      ))}

      <h3 className="settings-subtitle">{t('settings.privacy.blockedTitle')}</h3>
      <p className="settings-hint">{t('settings.privacy.blockedHelp')}</p>
      {state && state.blocked.length === 0 && <p className="settings-hint">{t('settings.privacy.blockedNone')}</p>}
      {state && state.blocked.length > 0 && (
        <ul className="blocked-list">
          {state.blocked.map((person) => (
            <li key={person.id}>
              <span>{person.username}</span>
              <button type="button" className="settings-button secondary" onClick={() => unblock(person.id)}>{t('settings.privacy.unblock')}</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}

export default PrivacySettings;
