import React, { useId } from 'react';
import '../../App.css';

// A switch with a title and an explanation under it (a checkbox that looks and is announced as a switch).
function SettingSwitch({ label, help, checked, disabled = false, onChange }) {
  const id = useId();
  return (
    <div className="settings-switch-row">
      <div className="settings-switch-text">
        <label htmlFor={id}>{label}</label>
        {help && <p className="settings-hint" id={`${id}-help`}>{help}</p>}
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="settings-switch"
        checked={checked}
        disabled={disabled}
        aria-describedby={help ? `${id}-help` : undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}

export default SettingSwitch;
