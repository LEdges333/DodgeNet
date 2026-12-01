import React from 'react';
import { Phone, PhoneMissed, Video } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { callLabel } from '../utils/callLabel';
import '../App.css';

// A record of a call between the messages: "Missed call", "Outgoing call · 2:13", ...
function CallEntry({ call, outgoing }) {
  const { t } = useTranslation();
  const missed = !outgoing && (call.outcome === 'missed' || call.outcome === 'busy');
  const Icon = missed ? PhoneMissed : call.video ? Video : Phone;
  return (
    <div className={`call-entry outcome-${call.outcome}${missed ? ' missed-incoming' : ''}`}>
      <Icon size={16} aria-hidden="true" />
      <span>{callLabel(call, outgoing, t)}</span>
    </div>
  );
}

export default CallEntry;
