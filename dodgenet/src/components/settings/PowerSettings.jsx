import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSetting, setSetting } from '../../services/settings';
import { useBattery, usePowerSaving, LOW_BATTERY } from '../../services/power';
import SettingSwitch from './SettingSwitch';
import '../../App.css';

const MODES = ['off', 'auto', 'on'];

function PowerSettings() {
  const { t } = useTranslation();
  const animations = useSetting('animations') === 'on';
  const mode = useSetting('power-saving');
  const battery = useBattery();
  const active = usePowerSaving();

  const percent = battery.supported ? Math.round(battery.level * 100) : null;

  return (
    <div>
      <SettingSwitch
        label={t('settings.power.animations')}
        help={t('settings.power.animationsHelp')}
        checked={animations}
        onChange={(on) => setSetting('animations', on ? 'on' : 'off')}
      />

      <div className="settings-row">
        <label htmlFor="power-saving-select">{t('settings.power.mode')}</label>
        <select
          id="power-saving-select"
          className="settings-select"
          value={mode}
          onChange={(event) => setSetting('power-saving', event.target.value)}
        >
          {MODES.map((name) => (
            <option key={name} value={name}>{t(`settings.power.modes.${name}`, { percent: LOW_BATTERY * 100 })}</option>
          ))}
        </select>
      </div>
      <p className="settings-hint">{t('settings.power.modeHelp')}</p>

      <p className="settings-status" role="status">
        {battery.supported
          ? t(battery.charging ? 'settings.power.batteryCharging' : 'settings.power.battery', { level: percent })
          : t('settings.power.unsupported')}
        {active && ` ${t('settings.power.active')}`}
      </p>
    </div>
  );
}

export default PowerSettings;
