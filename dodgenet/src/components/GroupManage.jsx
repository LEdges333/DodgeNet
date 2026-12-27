import React, { useState } from 'react';
import { Pencil, UserPlus, UserMinus, LogOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Avatar from './Avatar';
import { contactsUser, renameGroup, addGroupMembers, removeGroupMember } from '../services/api';
import { toast } from '../services/toast';
import { MAX_GROUP_MEMBERS } from '../services/groups';
import '../App.css';

// The panel under the header of a group chat: who is in the group, and what the person may do about it. Everybody can
// leave. An admin can also rename the group, add people (only from his contacts; the server leaves out those whose
// settings do not allow it, and says only how many) and remove people. Removing and leaving ask first: an accidental
// click must not throw somebody out. The server decides who may do what; the buttons only follow its answers.
function GroupManage({ group, myId, onChanged, onLeft }) {
  const { t } = useTranslation();
  const isAdmin = group.my_role === 'admin';

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name);
  const [adding, setAdding] = useState(false);
  const [choices, setChoices] = useState(null);     // the contacts that can be added; null while they are loaded
  const [chosen, setChosen] = useState([]);
  const [removing, setRemoving] = useState(null);   // the id of the member being asked about
  const [leaving, setLeaving] = useState(false);

  // One place for "do it, show the error if it fails".
  const run = async (action) => {
    setProblem(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setProblem(error.message);
    } finally {
      setBusy(false);
    }
  };

  const startRename = () => {
    setName(group.name);
    setRenaming(true);
    setAdding(false);
    setProblem(null);
  };
  const saveName = (event) => {
    event.preventDefault();
    const next = name.trim();
    if (!next || next === group.name) { setRenaming(false); return; }
    run(async () => {
      onChanged(await renameGroup(group.id, next));
      setRenaming(false);
    });
  };

  // The people that can be added: my contacts who are not in the group yet (and not blocked).
  const startAdding = () => {
    setRenaming(false);
    setAdding(true);
    setChosen([]);
    setChoices(null);
    run(async () => {
      const inGroup = new Set(group.members.map((member) => member.id));
      const contacts = await contactsUser();
      setChoices(contacts.filter((contact) => contact.is_contact && !contact.blocked && !inGroup.has(contact.id)));
    });
  };
  const toggleChosen = (id) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const submitAdding = (event) => {
    event.preventDefault();
    if (chosen.length === 0) return;
    if (group.members.length + chosen.length > MAX_GROUP_MEMBERS) {
      setProblem(t('group.tooMany', { max: MAX_GROUP_MEMBERS }));
      return;
    }
    run(async () => {
      const details = await addGroupMembers(group.id, chosen);
      if (details.not_added > 0) toast.info(t('group.notAdded', { count: details.not_added }));
      onChanged(details);
      setAdding(false);
      setChosen([]);
    });
  };

  const removeMember = (member) => run(async () => {
    await removeGroupMember(group.id, member.id);
    setRemoving(null);
    const members = group.members.filter((m) => m.id !== member.id);
    onChanged({ ...group, members, member_count: members.length });
  });

  const leave = () => run(async () => {
    await removeGroupMember(group.id, myId);
    onLeft();
  });

  return (
    <div className="group-members">
      <ul className="group-member-list">
        {group.members.map((member) => (
          <li key={member.id}>
            <Avatar userId={member.id} version={member.avatar_version} name={member.username} size={32} />
            <span className="group-member-name">{member.username}{member.id === myId ? ` (${t('group.you')})` : ''}</span>
            {member.role === 'admin' && <span className="blocked-badge">{t('group.admin')}</span>}
            {isAdmin && member.id !== myId && (removing === member.id ? (
              <span className="block-confirm" role="group" aria-label={t('group.removeQuestion', { name: member.username })}>
                <span>{t('group.removeQuestion', { name: member.username })}</span>
                <button type="button" className="header-text-button danger" disabled={busy} onClick={() => removeMember(member)}>{t('group.removeYes')}</button>
                <button type="button" className="header-text-button" onClick={() => setRemoving(null)}>{t('chatList.cancel')}</button>
              </span>
            ) : (
              <button
                type="button"
                className="header-icon-button"
                onClick={() => setRemoving(member.id)}
                aria-label={`${t('group.removeMember')}: ${member.username}`}
                title={t('group.removeMember')}
              >
                <UserMinus size={18} aria-hidden="true" />
              </button>
            ))}
          </li>
        ))}
      </ul>

      {isAdmin && !renaming && !adding && (
        <div className="group-actions">
          <button type="button" className="header-text-button" onClick={startRename}>
            <Pencil size={16} aria-hidden="true" /> {t('group.rename')}
          </button>
          <button type="button" className="header-text-button" onClick={startAdding}>
            <UserPlus size={16} aria-hidden="true" /> {t('group.addMembers')}
          </button>
        </div>
      )}

      {renaming && (
        <form className="group-rename" onSubmit={saveName}>
          <input
            type="text"
            value={name}
            maxLength={64}
            aria-label={t('group.namePlaceholder')}
            placeholder={t('group.namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />
          <button type="submit" className="header-text-button" disabled={busy || !name.trim()}>{t('group.save')}</button>
          <button type="button" className="header-text-button" onClick={() => setRenaming(false)}>{t('chatList.cancel')}</button>
        </form>
      )}

      {adding && (
        <form className="group-form" onSubmit={submitAdding}>
          {choices !== null && choices.length === 0 && <p className="empty-text">{t('group.addNobody')}</p>}
          {choices !== null && choices.length > 0 && (
            <ul className="member-picker">
              {choices.map((contact) => (
                <li key={contact.id}>
                  <label className="member-option">
                    <input type="checkbox" checked={chosen.includes(contact.id)} onChange={() => toggleChosen(contact.id)} disabled={busy} />
                    <Avatar userId={contact.id} version={contact.avatar_version} name={contact.username} size={32} />
                    <span>{contact.username}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="group-actions">
            <button type="submit" disabled={busy || chosen.length === 0}>{t('group.addDo')}</button>
            <button type="button" className="header-text-button" onClick={() => setAdding(false)}>{t('chatList.cancel')}</button>
          </div>
        </form>
      )}

      <div className="group-actions">
        {leaving ? (
          <span className="block-confirm" role="group" aria-label={t('group.leaveQuestion')}>
            <span>{t('group.leaveQuestion')}</span>
            <button type="button" className="header-text-button danger" disabled={busy} onClick={leave}>{t('group.leaveYes')}</button>
            <button type="button" className="header-text-button" onClick={() => setLeaving(false)}>{t('chatList.cancel')}</button>
          </span>
        ) : (
          <button type="button" className="header-text-button danger" onClick={() => { setLeaving(true); setProblem(null); }}>
            <LogOut size={16} aria-hidden="true" /> {t('group.leave')}
          </button>
        )}
      </div>

      {problem && <p className="error-text" role="alert">{problem}</p>}
    </div>
  );
}

export default GroupManage;
