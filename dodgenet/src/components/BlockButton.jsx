import React, { useState } from 'react';
import { Ban } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { blockUser, unblockUser } from '../services/api';
import '../App.css';

// Block / unblock in the header of a chat. Blocking asks first (an accidental click must not cut somebody off):
// "Block alice? [Yes, block] [Cancel]". A blocked person can neither write to you, nor call you, nor add you, nor see your
// photo, and is not told. Unblocking needs no question.
function BlockButton({ peer, blocked, onChange }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState(null);

  const run = async (action) => {
    setProblem(null);
    try {
      const state = await action(peer.id);
      onChange(state.blocked.some((person) => person.id === peer.id));
    } catch (error) {
      setProblem(error.message);
    } finally {
      setAsking(false);
    }
  };

  if (asking) {
    return (
      <span className="block-confirm" role="group" aria-label={t('chat.blockQuestion', { name: peer.username })}>
        <span>{t('chat.blockQuestion', { name: peer.username })}</span>
        <button type="button" className="header-text-button danger" onClick={() => run(blockUser)}>{t('chat.blockYes')}</button>
        <button type="button" className="header-text-button" onClick={() => setAsking(false)}>{t('chat.blockNo')}</button>
      </span>
    );
  }

  return (
    <>
      {problem && <span className="error-text header-problem" role="alert">{problem}</span>}
      {blocked ? (
        <button type="button" className="header-text-button" onClick={() => run(unblockUser)}>
          <Ban size={16} aria-hidden="true" /> {t('chat.unblock')}
        </button>
      ) : (
        <button type="button" className="header-icon-button" onClick={() => setAsking(true)} aria-label={t('chat.block')} title={t('chat.block')}>
          <Ban size={20} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

export default BlockButton;
