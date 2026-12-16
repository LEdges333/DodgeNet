import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting, setSetting } from '../../services/settings';
import { AUTOLOAD_LIMITS, dataSaverOn } from '../../services/autoload';
import { usePowerSaving } from '../../services/power';
import '../../App.css';

function LimitSelect({ id, label, settingKey }) {
  const { t } = useTranslation();
  const value = useSetting(settingKey);

  const optionLabel = (limit) => {
    if (limit === 'never' || limit === 'always') return t(`settings.data.${limit}`);
    return t('settings.data.upTo', { size: limit });
  };

  return (
    <div className="settings-row">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="settings-select" value={value} onChange={(event) => setSetting(settingKey, event.target.value)}>
        {AUTOLOAD_LIMITS.map((limit) => (
          <option key={limit} value={limit}>{optionLabel(limit)}</option>
        ))}
      </select>
    </div>
  );
}

// What is downloaded without a tap. The decision itself is in services/autoload.js.
function DataSettings() {
  const { t } = useTranslation();
  const powerSaving = usePowerSaving();   // also redraws the page when the battery or the power settings change
  const paused = powerSaving ? 'power' : (dataSaverOn() ? 'saver' : null);

  return (
    <div>
      <LimitSelect id="autoload-images" label={t('settings.data.images')} settingKey="autoload-images" />
      <LimitSelect id="autoload-audio" label={t('settings.data.audio')} settingKey="autoload-audio" />
      <p className="settings-hint">{t('settings.data.help')}</p>
      {paused && (
        <p className="settings-status" role="status">
          {t(paused === 'power' ? 'settings.data.pausedPower' : 'settings.data.pausedSaver')}
        </p>
      )}
    </div>
  );
}

export default DataSettings;
