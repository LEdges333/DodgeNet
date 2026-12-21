import React, { useState } from 'react';
import { UserPlus, UserMinus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { addContact, removeContact } from '../services/api';
import '../App.css';

// Add to contacts / remove from contacts, in the header of a chat. Adding needs no approval and the other person is not
// told; a contact is an entry in my own list. It matters for what the person may do: by default a stranger can only
// write to me, a call or my photo needs me to have him in my contacts. Removing keeps the conversation.
function ContactButton({ peer, onChange }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  const run = async (action, becomes) => {
    setProblem(null);
    setBusy(true);
    try {
      await action();
      onChange(becomes);
    } catch (error) {
      setProblem(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {problem && <span className="error-text header-problem" role="alert">{problem}</span>}
      {peer.is_contact ? (
        <button type="button" className="header-icon-button" disabled={busy}
          onClick={() => run(() => removeContact(peer.id), false)}
          aria-label={t('contact.remove')} title={t('contact.remove')}>
          <UserMinus size={20} aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className="header-text-button" disabled={busy}
          onClick={() => run(() => addContact(peer.username), true)}>
          <UserPlus size={16} aria-hidden="true" /> {t('contact.add')}
        </button>
      )}
    </>
  );
}

export default ContactButton;
