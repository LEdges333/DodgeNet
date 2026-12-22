import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserPlus, Users, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { contactsUser as getContacts, addContact, groupsList, createGroup } from '../services/api';
import Avatar from '../components/Avatar';
import { onEvent } from '../services/events';
import { toast } from '../services/toast';
import { MAX_GROUP_MEMBERS } from '../services/groups';
import { callLabel } from '../utils/callLabel';
import '../App.css';

// The personal chats and the groups of the person. A broken list of groups must not hide the contacts.
const loadAll = () => Promise.all([getContacts(), groupsList().catch(() => [])]);

function ChatList() {
  const { t } = useTranslation();
  const [contacts, setContacts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // The form that is open above the list: to add a contact, to make a group, or none
  const [form, setForm] = useState(null);   // 'contact' | 'group' | null
  const [newUsername, setNewUsername] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The form of a new group
  const [groupName, setGroupName] = useState('');
  const [chosen, setChosen] = useState([]);   // ids of the chosen contacts

  const navigate = useNavigate();
  const myId = Number(localStorage.getItem('userId'));

  // Text shown under a contact's name: the last message, or what it consists of.
  const preview = (contact) => {
    if (contact.decrypt_failed) return t('chatList.encrypted');
    if (contact.last_unsupported) return t('chat.unsupported');
    if (contact.last_call) return callLabel(contact.last_call, contact.last_sender_id === myId, t);
    if (contact.last_message) return contact.last_message;
    if (contact.last_files === 1) return t('chatList.attachment');
    if (contact.last_files > 1) return t('chatList.attachments', { count: contact.last_files });
    return t('chatList.noMessages');
  };

  // The same for a group, with the name of the sender in front ("You" for my own message).
  const groupPreview = (group) => {
    if (group.decrypt_failed) return t('chatList.encrypted');
    if (group.last_unsupported) return t('chat.unsupported');
    let text = group.last_message;
    if (!text && group.last_files === 1) text = t('chatList.attachment');
    if (!text && group.last_files > 1) text = t('chatList.attachments', { count: group.last_files });
    if (!text) return t('chatList.noMessages');
    const name = group.last_sender_id === myId ? t('group.you') : group.last_sender_username;
    return t('group.preview', { name, text });
  };

  // Were moving the loading function out so that we can call it again after adding something.
  const loadContacts = async () => {
    try {
      const [contactList, groupList] = await loadAll();
      setContacts(contactList);
      setGroups(groupList);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  // First load. State is only set when the answer arrives (not inside the effect itself).
  useEffect(() => {
    let cancelled = false;
    loadAll()
      .then(([contactList, groupList]) => {
        if (cancelled) return;
        setContacts(contactList);
        setGroups(groupList);
      })
      .catch((err) => console.error(err))
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // Live: a new message changes the preview of a chat, so the list is reloaded when one arrives (and when a group
  // changes, and after a lost connection, when events may have been missed).
  useEffect(() => {
    let alive = true;
    const reload = () => loadAll()
      .then(([contactList, groupList]) => {
        if (!alive) return;
        setContacts(contactList);
        setGroups(groupList);
      })
      .catch(() => {});
    const unsubscribe = [
      onEvent('message', reload), onEvent('resync', reload), onEvent('conversation-changed', reload),
      onEvent('group-message', reload), onEvent('group-changed', reload), onEvent('group-removed', reload),
    ];
    return () => { alive = false; unsubscribe.forEach((off) => off()); };
  }, []);

  const toggleForm = (which) => {
    setForm(form === which ? null : which);
    setError('');
  };

  const handleAddContact = async (e) => {
    e.preventDefault();
    if (!newUsername.trim()) return;

    setError('');
    setIsSubmitting(true);

    try {
      await addContact(newUsername.trim());
      setNewUsername('');
      setForm(null);
      
      // Updating the contact list
      await loadContacts(); 
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // The people that a group can be made of: the ones that are in my contacts (the server decides who of them may be added)
  const choices = contacts.filter((contact) => contact.is_contact && !contact.blocked);
  const toggleChosen = (id) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  const handleCreateGroup = async (e) => {
    e.preventDefault();
    const name = groupName.trim();
    if (!name || chosen.length === 0) return;
    if (chosen.length + 1 > MAX_GROUP_MEMBERS) {
      setError(t('group.tooMany', { max: MAX_GROUP_MEMBERS }));
      return;
    }

    setError('');
    setIsSubmitting(true);
    try {
      const group = await createGroup(name, chosen);
      if (group.not_added > 0) toast.info(t('group.notAdded', { count: group.not_added }));
      setGroupName('');
      setChosen([]);
      setForm(null);
      navigate(`/group/${group.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return <div className="chat-list"><p>{t('chatList.loading')}</p></div>;
  }

  // Contacts and groups in one list, the newest activity first.
  const items = [
    ...contacts.map((contact) => ({ kind: 'contact', key: `c${contact.id}`, name: contact.username, time: contact.last_timestamp ?? '', contact })),
    ...groups.map((group) => ({ kind: 'group', key: `g${group.id}`, name: group.name, time: group.last_timestamp ?? group.created_at ?? '', group })),
  ].sort((a, b) => {
    if (a.time !== b.time) return a.time < b.time ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="chat-list">
      <div className="chat-list-header">
        <h2>{t('chatList.title')}</h2>
        <div className="chat-list-actions">
          <button 
            className="add-contact-btn"
            onClick={() => toggleForm('group')}
          >
            {form === 'group' ? <X size={18} /> : <Users size={18} />}
            <span>{form === 'group' ? t('chatList.cancel') : t('group.new')}</span>
          </button>
          <button 
            className="add-contact-btn"
            onClick={() => toggleForm('contact')}
          >
            {form === 'contact' ? <X size={18} /> : <UserPlus size={18} />}
            <span>{form === 'contact' ? t('chatList.cancel') : t('chatList.add')}</span>
          </button>
        </div>
      </div>

      {form === 'contact' && (
        <form className="add-contact-form" onSubmit={handleAddContact}>
          <div className="input-group">
            <input
              type="text"
              placeholder={t('chatList.usernamePlaceholder')}
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              disabled={isSubmitting}
            />
            <button type="submit" disabled={isSubmitting}>
              {isSubmitting ? '...' : t('chatList.search')}
            </button>
          </div>
          {error && <p className="error-text">{error}</p>}
        </form>
      )}

      {form === 'group' && (
        <form className="group-form" onSubmit={handleCreateGroup}>
          <input
            type="text"
            placeholder={t('group.namePlaceholder')}
            value={groupName}
            maxLength={64}
            onChange={(e) => setGroupName(e.target.value)}
            disabled={isSubmitting}
          />
          <p className="settings-hint">{t('group.chooseMembers')}</p>
          {choices.length === 0 ? (
            <p className="empty-text">{t('group.noContacts')}</p>
          ) : (
            <ul className="member-picker">
              {choices.map((contact) => (
                <li key={contact.id}>
                  <label className="member-option">
                    <input
                      type="checkbox"
                      checked={chosen.includes(contact.id)}
                      onChange={() => toggleChosen(contact.id)}
                      disabled={isSubmitting}
                    />
                    <Avatar userId={contact.id} version={contact.avatar_version} name={contact.username} size={32} />
                    <span>{contact.username}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="error-text">{error}</p>}
          <button type="submit" disabled={isSubmitting || !groupName.trim() || chosen.length === 0}>
            {isSubmitting ? '...' : t('group.create')}
          </button>
        </form>
      )}

      {/* The chats: contacts and groups */}
      {items.length === 0 ? (
        <p className="empty-text">{t('chatList.empty')}</p>
      ) : (
        items.map((item) => (item.kind === 'group' ? (
          <div
            key={item.key}
            className="contact-card"
            onClick={() => navigate(`/group/${item.group.id}`)}
          >
            <Avatar userId={0} version={null} name={item.group.name} size={44} />
            <div className="contact-text">
              <h3><Users size={14} className="group-icon" aria-hidden="true" />{item.group.name}</h3>
              <p>{groupPreview(item.group)}</p>
            </div>
          </div>
        ) : (
          <div
            key={item.key}
            className="contact-card"
            onClick={() => navigate(`/chat/${item.contact.id}`, { state: { peer: item.contact } })}
          >
            <Avatar userId={item.contact.id} version={item.contact.avatar_version} name={item.contact.username} size={44} />
            <div className="contact-text">
              <h3>{item.contact.username}{item.contact.blocked && <span className="blocked-badge">{t('chat.blockedBadge')}</span>}</h3>
              <p>{preview(item.contact)}</p>
            </div>
          </div>
        )))
      )}
    </div>
  );
}

export default ChatList;
