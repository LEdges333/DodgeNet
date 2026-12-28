import axios from 'axios';
import i18n from '../i18n';
import { errorMessage } from './errors';
import { MAX_GROUP_COPY_CHARS } from './groups';
import { notifyAuthChanged } from './auth';
import { generateKeyPair, encryptMessage, decryptMessage, saveKeyPair, getMyPrivateKey, getMyPublicKey, adoptLegacyKeys, adoptRenamedKeys, renameKeys, importKeyFile, keyError, encryptFile, decryptFile } from './crypto';
import { reportReachable, reportUnreachable } from './connection';
import { buildEnvelope, parseEnvelope, sanitizeFileName, isInlineImage, MAX_FILES_PER_MESSAGE, MAX_FILE_SIZE, MAX_VOICE_SECONDS } from './envelope';
import { makeThumbnail } from './image';



const FRONTS = ['https://dodgenet1.onrender.com'];
/* 
const FRONTS = [
  'http://localhost:5000',
];
*/

/*
 * A universal wrapper around axios that tries multiple frontends in case of unavailability.
 * It uses all API functions — since all frontends point to the same backend,
 * there is no risk of data desynchronization between the "nodes"
 */
async function requestWithFailover(path, options = {}) {
  let lastError;

  for (const front of FRONTS) {
    try {
      const response = await axios({
        url: `${front}${path}`,
        timeout: 4000,
        ...options,
      });
      reportReachable(front);
      return response;
    } catch (error) {
      // The caller cancelled the request itself (the event loop does when the person logs out): not a failure.
      if (axios.isCancel(error)) throw error;

      // A 4xx answer means the server was reached and refused the request on purpose
      // (wrong password, file too large...). Another front would refuse it too, so do not retry.
      if (error.response && error.response.status < 500) {
        reportReachable(front);
        throw error;
      }

      lastError = error;
      console.warn(`The front ${front} is unavailable, trying the next one.`);
    }
  }

  reportUnreachable();   // every front failed: this is the only case that shows "Connection lost"
  throw lastError;
}

// The events for the logged-in person (see services/events.js). With wait > 0 the server keeps the request open
// until there is an event or the time is up ("long polling"), so the request timeout must be longer than the wait.
// The answer has "superseded": true if a newer waiting request of the same person (another tab, a reload) ended this one:
// the server keeps at most two of them (MAX_POLLS_PER_USER), see services/events.js.
export const fetchEvents = async (after, { wait = 25, signal } = {}) => {
  const response = await requestWithFailover(`/api/events?after=${after}&wait=${wait}`, {
    method: 'get',
    headers: authHeader(),
    timeout: (wait + 10) * 1000,
    signal,
  });
  return response.data;   // { events: [{ id, type, data }], cursor, reset }
};

// Calls: one encrypted signal for another person (the server passes it on and cannot read it), and the STUN/TURN
// servers that the browser should use. See services/calls.js.
// `offer` says that this is the first signal of a call ("calling you"): the server then also checks whether the other
// person takes calls at all. (The signals are encrypted, so the server cannot see that by itself.)
export const sendCallSignal = async (to, payload, nonce, offer = false) => {
  await requestWithFailover('/api/calls/signal', {
    method: 'post',
    data: { to, payload, nonce, ...(offer ? { offer: true } : {}) },
    headers: authHeader(),
  });
};

export const fetchIceServers = async () => {
  const response = await requestWithFailover('/api/ice-servers', { method: 'get', headers: authHeader() });
  return response.data;   // { iceServers: [...], relayAvailable: boolean }
};

function authHeader() {
  const token = localStorage.getItem('token');
  return { Authorization: `Bearer ${token}` };
}

// Cache of the interlocutors public keys
const publicKeyCache = new Map();

export async function getPublicKeyOf(userId) {
  if (publicKeyCache.has(userId)) {
    return publicKeyCache.get(userId);
  }

  const response = await requestWithFailover(`/api/user-key/${userId}`, {
    method: 'get',
    headers: authHeader(),
  });

  const publicKey = response.data.public_key;
  publicKeyCache.set(userId, publicKey);
  return publicKey;
}

// Registration - generates a key pair locally; the private key never leaves the client.
export const registerUser = async (typedName, email, password) => {
  // The server keeps names in their normal form (NFKC: full-width letters become ordinary ones and so on), so the keys are
  // saved under that name too.
  const username = typedName.normalize('NFKC').trim();
  try {
    const { publicKey, privateKey } = await generateKeyPair();

    const response = await requestWithFailover('/registration', {
      method: 'post',
      data: { username, email, password, public_key: publicKey },
    });

    saveKeyPair(username, publicKey, privateKey);
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.registration'));
  }
};

// Login
export const loginUser = async (username, password) => {
  try {
    const response = await requestWithFailover('/login', {
      method: 'post',
      data: { username, password },
    });
 
    if (response.data.token) {
      clearAvatarCache();
      localStorage.setItem('token', response.data.token);
      localStorage.setItem('username', response.data.username || username);
      localStorage.setItem('activeUsername', response.data.username || username);
      localStorage.setItem('userId', response.data.user_id);

      // Keys saved by an older version (one pair per browser) are moved to this account if they match. So are keys saved
      // under an OLD name of the account, when its name was changed on another device: they are found by their public key.
      try {
        const serverPublicKey = await getPublicKeyOf(response.data.user_id);
        await adoptLegacyKeys(response.data.username || username, serverPublicKey);
        await adoptRenamedKeys(response.data.username || username, serverPublicKey);
      } catch (e) {
        console.warn('Could not check the local keys:', e);
      }
      // Everything is saved: the screens may change from "sign in" to the messenger now (see services/auth.js)
      notifyAuthChanged();
    }
 
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.login'));
  }
};

// Profile
export const profilUser = async () => {
  try {
    const response = await requestWithFailover('/api/profile', {
      method: 'get',
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.profile'));
  }
};


// Profile photo. The browser has already made it a small 256x256 image (see services/image.js).
export const uploadAvatar = async (blob) => {
  try {
    const response = await requestWithFailover('/api/profile/avatar', {
      method: 'put',
      data: blob,
      headers: { ...authHeader(), 'Content-Type': blob.type || 'application/octet-stream' },
    });
    return response.data.avatar_version;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.avatarUpload'));
  }
};

export const deleteAvatar = async () => {
  try {
    await requestWithFailover('/api/profile/avatar', { method: 'delete', headers: authHeader() });
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.avatarDelete'));
  }
};

// The photo of a user as an address an <img> can show (a blob: URL). The request needs the login token,
// which an <img src> cannot send, so the image is fetched here. The version is part of the cache key:
// a new photo has a new version and is fetched again, an unchanged one is never fetched twice.
const avatarCache = new Map();

export function getAvatarUrl(userId, version) {
  const key = `${userId}:${version}`;
  if (!avatarCache.has(key)) {
    const request = requestWithFailover(`/api/users/${userId}/avatar?v=${version}`, {
      method: 'get',
      headers: authHeader(),
      responseType: 'arraybuffer',
    })
      .then((response) => URL.createObjectURL(new Blob([response.data], { type: response.headers['content-type'] })))
      .catch((error) => {
        avatarCache.delete(key);   // do not remember a failure
        throw error;
      });
    avatarCache.set(key, request);
  }
  return avatarCache.get(key);
}

// Photos of the previous account must not stay in memory after another login.
function clearAvatarCache() {
  for (const request of avatarCache.values()) {
    request.then((url) => URL.revokeObjectURL(url)).catch(() => {});
  }
  avatarCache.clear();
}

// Change password. The keys are not affected: they are not derived from the password.
// Change of the name and / or the e-mail address (the password is always needed). When the name changes, the keys of
// this browser move to the new name at once, otherwise the messages could no longer be read here.
export const updateAccount = async ({ username, email, currentPassword }) => {
  try {
    const oldName = localStorage.getItem('activeUsername');
    const response = await requestWithFailover('/api/profile', {
      method: 'put',
      data: { username, email, current_password: currentPassword },
      headers: authHeader(),
    });
    const newName = response.data.username;
    if (newName && oldName !== newName) {
      renameKeys(oldName, newName);
      localStorage.setItem('username', newName);
      localStorage.setItem('activeUsername', newName);
    }
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.updateAccount'));
  }
};

// Privacy: who may write to me, add me, call me, see my photo; and the people I blocked. See PRIVACY_OPTIONS in the
// backend. Every call returns the whole state: { message, add, call, photo, blocked: [{ id, username }] }.
export const getPrivacy = async () => {
  try {
    const response = await requestWithFailover('/api/privacy', { method: 'get', headers: authHeader() });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.privacy'));
  }
};

export const setPrivacy = async (changes) => {
  try {
    const response = await requestWithFailover('/api/privacy', { method: 'put', data: changes, headers: authHeader() });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.privacy'));
  }
};

export const blockUser = async (userId) => {
  try {
    const response = await requestWithFailover('/api/blocks', { method: 'post', data: { user_id: userId }, headers: authHeader() });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.privacy'));
  }
};

export const unblockUser = async (userId) => {
  try {
    const response = await requestWithFailover(`/api/blocks/${userId}`, { method: 'delete', headers: authHeader() });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.privacy'));
  }
};

export const changePassword = async (oldPassword, newPassword, confirmation) => {
  try {
    const response = await requestWithFailover('/api/change-password', {
      method: 'post',
      data: { old_password: oldPassword, new_password: newPassword, confirmation },
      headers: authHeader(),
    });
    // The server cancels every old token when the password changes (this device's too) and sends a new one.
    if (response.data.token) {
      localStorage.setItem('token', response.data.token);
    }
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.changePassword'));
  }
};

// Logout: the server cancels every token of the account. Call it BEFORE the token is removed from localStorage and do
// not wait for it: the header is read at once, and an unreachable server must not hold the person back.
export const logoutUser = async () => {
  try {
    await requestWithFailover('/api/logout', { method: 'post', headers: authHeader() });
  } catch {
    // The token may be expired already or the server unreachable: the browser forgets the token anyway.
  }
};


// Import of a key backup file for the account that is logged in now.
// The key is accepted only if its public key equals the one the server has for this account,
// so a file of another account (or a forged one) can never replace the local keys.
export const importKeys = async (file, passphrase) => {
  const username = localStorage.getItem('activeUsername');
  const userId = localStorage.getItem('userId');
  if (!username || !userId) throw keyError('generic');

  const { publicKey, privateKey } = await importKeyFile(file, passphrase);

  let serverPublicKey;
  try {
    serverPublicKey = await getPublicKeyOf(userId);
  } catch {
    throw keyError('generic');
  }
  if (serverPublicKey !== publicKey) throw keyError('wrong_account');

  saveKeyPair(username, publicKey, privateKey);
};


// The checks that every message goes through before anything is encrypted or sent: there is something to send, and the
// files are not too many, not empty and not too big.
function checkFilesToSend(text, files) {
  if (!text && files.length === 0) {
    throw new Error(i18n.t('errors.emptyMessage'));
  }
  if (files.length > MAX_FILES_PER_MESSAGE) {
    throw new Error(i18n.t('chat.errors.tooManyFiles', { max: MAX_FILES_PER_MESSAGE }));
  }
  for (const file of files) {
    if (file.size === 0) throw new Error(i18n.t('chat.errors.emptyFile', { name: file.name }));
    if (file.size > MAX_FILE_SIZE) {
      throw new Error(i18n.t('chat.errors.fileTooLarge', { name: file.name, max: MAX_FILE_SIZE / (1024 * 1024) }));
    }
  }
}

// Encrypts the files and uploads them one by one (so only one file is in memory at a time). `target` says for whom:
// { recipientId } for a personal message, { groupId } for a group. The envelope entries go to `attachments` and the
// ids of the uploads to `uploadedIds` AS THEY ARE MADE, so that the caller can delete the uploads if a later step fails.
async function prepareFiles(files, meta, target, attachments, uploadedIds) {
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const { data, key } = await encryptFile(new Uint8Array(await file.arrayBuffer()));
    const id = await uploadAttachment(target, data);
    uploadedIds.push(id);
    const entry = {
      id,
      key,
      name: sanitizeFileName(file.name),
      // the plain type only: a recorder says "audio/webm;codecs=opus", the envelope wants "audio/webm"
      mime: (file.type || 'application/octet-stream').split(';')[0].trim().toLowerCase(),
      size: file.size,
    };
    // `meta[i]` describes the i-th file; {kind: 'voice', duration} makes it a voice message
    const info = meta[i];
    if (info?.kind === 'voice' && Number.isFinite(info.duration) && info.duration > 0 && info.duration <= MAX_VOICE_SECONDS + 5) {
      entry.kind = 'voice';
      entry.duration = Math.round(info.duration * 10) / 10;
    }
    // a photo gets a tiny preview inside the (encrypted) envelope; if one cannot be made, it goes without
    if (isInlineImage(entry)) {
      const thumb = await makeThumbnail(file);
      if (thumb) entry.thumb = thumb;
    }
    attachments.push(entry);
  }
}

// Sending a message - encrypts it before sending.
// A message can contain text, files, or both. `files` is an array of browser File objects.
// Each file is encrypted in the browser and uploaded first; its id and key then go into the
// message envelope, which is encrypted like any other message.
export const sendMessage = async (receiverId, text, files = [], meta = []) => {
  const myPrivateKey = getMyPrivateKey();
 
  if (!myPrivateKey) {
    throw new Error(i18n.t('errors.noKeys'));
  }

  checkFilesToSend(text, files);
 
  const recipientPublicKey = await getPublicKeyOf(receiverId);
  if (!recipientPublicKey) {
    throw new Error(i18n.t('errors.noRecipientKey'));
  }

  // Files are uploaded BEFORE the message, so a failure in between (the connection is lost, the server refuses
  // the message) would leave uploaded files that belong to no message. Their ids are remembered here:
  // the server ties them to the message when it is stored, and on a failure they are deleted again.
  const attachments = [];
  const uploadedIds = [];
  try {
    await prepareFiles(files, meta, { recipientId: receiverId }, attachments, uploadedIds);

    const { ciphertext, nonce } = await encryptMessage(
      buildEnvelope(text, attachments), recipientPublicKey, myPrivateKey
    );

    let response;
    try {
      response = await requestWithFailover('/api/send-message', {
        method: 'post',
        data: { receiver_id: receiverId, text: ciphertext, nonce, attachments: uploadedIds },
        headers: authHeader(),
      });
    } catch (error) {
      // the server's own reason when it gave one, "no connection" otherwise
      throw new Error(errorMessage(error, 'errors.channelsUnavailable'));
    }

    // We return the original text for instant display.
    return {
      id: response.data.id || Date.now(),
      text,
      files: attachments,
      sender_id: Number(localStorage.getItem('userId')),
      receiver_id: Number(receiverId),
    };
  } catch (error) {
    discardUploads(uploadedIds);   // not awaited: the person should see "not sent" at once
    throw error;
  }
};

// Writes a record of a call into the conversation (see "call" in services/envelope.js). Like every message it is
// encrypted for the other person, so the server only sees that a message was sent.
export const sendCallLog = async (receiverId, call) => {
  const myPrivateKey = getMyPrivateKey();
  if (!myPrivateKey) return;
  const recipientPublicKey = await getPublicKeyOf(receiverId);
  const { ciphertext, nonce } = await encryptMessage(buildEnvelope('', [], call), recipientPublicKey, myPrivateKey);
  await requestWithFailover('/api/send-message', {
    method: 'post',
    data: { receiver_id: receiverId, text: ciphertext, nonce, attachments: [] },
    headers: authHeader(),
  });
};

// Deletes uploads of a message that was not sent. Best effort: the server refuses to delete a file that belongs
// to a stored message, so this is safe even when the message did arrive and only the answer was lost.
// Whatever cannot be deleted now (no connection) is removed by the server's own cleanup after an hour.
function discardUploads(ids) {
  return Promise.allSettled(
    ids.map((id) => requestWithFailover(`/api/attachments/${id}`, {
      method: 'delete',
      headers: authHeader(),
      timeout: 8000,
    }))
  );
}

// Uploads an encrypted file. The server only gets ciphertext and learns nothing about the file.
// `target` is { recipientId } (a personal message: only the two people can download it) or { groupId } (a group: every
// member can).
async function uploadAttachment(target, encryptedBytes) {
  const query = target.groupId !== undefined
    ? `group_id=${encodeURIComponent(target.groupId)}`
    : `recipient_id=${encodeURIComponent(target.recipientId)}`;
  try {
    const response = await requestWithFailover(`/api/attachments?${query}`, {
      method: 'post',
      data: encryptedBytes,
      headers: { ...authHeader(), 'Content-Type': 'application/octet-stream' },
      timeout: 120000,            // a big file needs more than the 4 seconds of ordinary requests
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
    return response.data.id;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.uploadFailed'));
  }
}

// The size of the encrypted file on the server: the header (24 bytes), the file, and 17 bytes of authentication for every
// 64 KiB chunk (see encryptFile in crypto.js). Used for the progress when the server does not say the size itself.
const expectedEncryptedSize = (size) => 24 + size + Math.ceil(size / 65536) * 17;

// Downloads and decrypts an attachment described in a message envelope. Returns a Uint8Array.
//   signal      an AbortController's signal: aborting it stops the download (the error is the cancel error of axios)
//   onProgress  called with a number from 0 to 1 while the encrypted file is arriving
export const downloadAttachment = async (file, { signal, onProgress } = {}) => {
  let response;
  try {
    response = await requestWithFailover(`/api/attachments/${file.id}`, {
      method: 'get',
      headers: authHeader(),
      responseType: 'arraybuffer',
      timeout: 120000,
      maxContentLength: Infinity,
      signal,
      onDownloadProgress: onProgress
        ? (event) => onProgress(Math.min(1, event.loaded / (event.total || expectedEncryptedSize(file.size))))
        : undefined,
    });
  } catch (error) {
    if (axios.isCancel(error)) throw error;   // the person cancelled: not a failure to translate
    throw new Error(errorMessage(error, 'errors.downloadFailed'));
  }

  const bytes = await decryptFile(new Uint8Array(response.data), file.key);
  // The size written in the envelope must match, otherwise the file is not what the sender described.
  if (bytes.length !== file.size) throw keyError('corrupt_file');
  return bytes;
};

// Contact list
export const contactsUser = async () => {
  const myPrivateKey = getMyPrivateKey();

  try {
    const response = await requestWithFailover('/api/contacts', {
      method: 'get',
      headers: authHeader(),
    });

    // The server sends the literal "No messages" for an empty conversation.
    // We turn it into null so the UI can show it in the selected language.
    const contacts = response.data.map((c) =>
      c.last_message === 'No messages' ? { ...c, last_message: null } : c
    );

    // No keys for this account on this device: nothing can be decrypted.
    if (!myPrivateKey) {
      return contacts.map((c) =>
        c.last_message && c.last_nonce ? { ...c, last_message: null, decrypt_failed: true } : c
      );
    }

    const contactsWithDecrypted = await Promise.all(
      contacts.map(async (contact) => {
        if (!contact.last_message || !contact.last_nonce) {
          return contact;
        }
        try {
          const theirPublicKey = await getPublicKeyOf(contact.id);
          const decrypted = await decryptMessage(
            contact.last_message,
            contact.last_nonce,
            theirPublicKey,
            myPrivateKey
          );
          if (decrypted === null) {
            return { ...contact, last_message: null, decrypt_failed: true };
          }
          // The preview shows the text; for a message with only files the list shows "Attachment".
          const envelope = parseEnvelope(decrypted);
          return {
            ...contact,
            last_message: envelope.text || null,
            last_files: envelope.files.length,
            last_call: envelope.call ?? null,
            last_unsupported: envelope.unsupported,
          };
        } catch {
          return { ...contact, last_message: null, decrypt_failed: true };
        }
      })
    );

    return contactsWithDecrypted;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.loadContacts'));
  }
};

// Message history
export const getMessage = async (receiverId) => {
  const myPrivateKey = getMyPrivateKey();

  try {
    const response = await requestWithFailover(`/api/messages/${receiverId}`, {
      method: 'get',
      headers: authHeader(),
    });

    // No keys for this account on this device: nothing can be decrypted.
    if (!myPrivateKey) {
      return response.data.map((msg) =>
        msg.nonce ? { ...msg, text: null, decrypt_failed: true } : msg
      );
    }

    const otherPublicKey = await getPublicKeyOf(receiverId);

    const decryptedMessages = await Promise.all(
      response.data.map(async (msg) => {
        // A message without a nonce was stored before encryption existed: it is plain text.
        if (!msg.nonce) return msg;

        const plaintext = await decryptMessage(msg.text, msg.nonce, otherPublicKey, myPrivateKey);
        if (plaintext === null) return { ...msg, text: null, decrypt_failed: true };

        const { text, files, call, unsupported } = parseEnvelope(plaintext);
        return { ...msg, text, files, call, unsupported };
      })
    );

    return decryptedMessages;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.loadMessages'));
  }
};

// Add contact
export const addContact = async (username) => {
  try {
    const response = await requestWithFailover('/api/contacts/add', {
      method: 'post',
      data: { username },
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.addContact'));
  }
};

// Remove a contact: only from my own list. The conversation stays, and the other person is not told.
export const removeContact = async (userId) => {
  try {
    const response = await requestWithFailover(`/api/contacts/${userId}`, {
      method: 'delete',
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.removeContact'));
  }
};


// ---- Groups ---------------------------------------------------------------------------------------------------------
// Every member gets his OWN copy of every message, encrypted in this browser with crypto_box (me -> that member), like a
// personal message; the server keeps the copies and hands out to each member only his own (see "Groups" in
// backend/app.py). So there is no key of the group, and a copy opens only with the keys of its real sender.

// An error that keeps the code of the server (so a screen can tell "no such group" from "no connection").
function groupError(error, fallbackKey) {
  const result = new Error(errorMessage(error, fallbackKey));
  result.code = error.response?.data?.code ?? null;
  return result;
}

// The public key that opens a copy sent by `senderId`: his own key. For my own messages it is MY key, because the copy
// that I make for myself is encrypted to my own key. `members` (from getGroup) saves a request per sender; a person who
// has left the group is not in it, and his key is asked for.
async function groupSenderKey(senderId, members = []) {
  if (senderId === Number(localStorage.getItem('userId'))) return getMyPublicKey();
  return members.find((member) => member.id === senderId)?.public_key ?? getPublicKeyOf(senderId);
}

// What a message of a group is, after opening its envelope: the same fields as a personal message has.
async function openGroupCopy(copy, senderId, members, myPrivateKey) {
  try {
    const plaintext = await decryptMessage(copy.text, copy.nonce, await groupSenderKey(senderId, members), myPrivateKey);
    if (plaintext === null) return { decrypted: false };
    const { text, files, unsupported } = parseEnvelope(plaintext);
    return { decrypted: true, text, files, unsupported };
  } catch {
    return { decrypted: false };
  }
}

// The groups of the person, newest activity first, with the last message opened for the list.
export const groupsList = async () => {
  const myPrivateKey = getMyPrivateKey();
  try {
    const response = await requestWithFailover('/api/groups', { method: 'get', headers: authHeader() });
    return await Promise.all(response.data.map(async (group) => {
      if (!group.last_message || !group.last_nonce) return { ...group, last_message: null };
      if (!myPrivateKey) return { ...group, last_message: null, decrypt_failed: true };
      const opened = await openGroupCopy(
        { text: group.last_message, nonce: group.last_nonce }, group.last_sender_id, [], myPrivateKey
      );
      if (!opened.decrypted) return { ...group, last_message: null, decrypt_failed: true };
      return { ...group, last_message: opened.text || null, last_files: opened.files.length, last_unsupported: opened.unsupported };
    }));
  } catch (error) {
    throw new Error(errorMessage(error, 'errors.loadGroups'));
  }
};

// One group with its members (and their public keys). Only a member may ask: otherwise the error has the code
// "group_not_found".
export const getGroup = async (groupId) => {
  try {
    const response = await requestWithFailover(`/api/groups/${groupId}`, { method: 'get', headers: authHeader() });
    return response.data;
  } catch (error) {
    throw groupError(error, 'errors.loadGroup');
  }
};

// Creates a group of the person and the chosen people. The answer is the group and "not_added": how many of the chosen
// people could not be added (their privacy settings do not allow it; the server does not say who).
export const createGroup = async (name, memberIds) => {
  try {
    const response = await requestWithFailover('/api/groups', {
      method: 'post',
      data: { name, members: memberIds },
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw groupError(error, 'errors.createGroup');
  }
};

// The messages of a group, opened. `members` is the list from getGroup (it holds the keys of the senders).
export const getGroupMessages = async (groupId, members = []) => {
  const myPrivateKey = getMyPrivateKey();
  try {
    const response = await requestWithFailover(`/api/groups/${groupId}/messages`, { method: 'get', headers: authHeader() });
    return await Promise.all(response.data.map(async (message) => {
      if (!myPrivateKey) return { ...message, text: null, decrypt_failed: true };
      const opened = await openGroupCopy(message, message.sender_id, members, myPrivateKey);
      if (!opened.decrypted) return { ...message, text: null, decrypt_failed: true };
      return { ...message, text: opened.text, files: opened.files, unsupported: opened.unsupported };
    }));
  } catch (error) {
    throw groupError(error, 'errors.loadMessages');
  }
};

// Sends a message to a group: text, files (and voice messages), or both. One encrypted copy for EVERY member, the sender
// included. The files are encrypted and uploaded ONCE for the whole group (the key of each file is in the envelope, so in
// every copy). If somebody joined or left in the meantime the server refuses the list ("members_changed"): the members are
// asked for again and the same files are sent, up to three times.
export const sendGroupMessage = async (groupId, text, files = [], meta = []) => {
  const myPrivateKey = getMyPrivateKey();
  const myPublicKey = getMyPublicKey();
  if (!myPrivateKey || !myPublicKey) throw new Error(i18n.t('errors.noKeys'));
  checkFilesToSend(text, files);
  const myId = Number(localStorage.getItem('userId'));

  // As in a personal message: the uploads that belong to no message (a failure in between) are deleted again.
  const attachments = [];
  const uploadedIds = [];
  try {
    await prepareFiles(files, meta, { groupId }, attachments, uploadedIds);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const group = await getGroup(groupId);
      const envelope = buildEnvelope(text, attachments);

      const copies = [];
      for (const member of group.members) {
        const key = member.id === myId ? myPublicKey : member.public_key;
        if (!key) throw new Error(i18n.t('errors.noRecipientKey'));
        const { ciphertext, nonce } = await encryptMessage(envelope, key, myPrivateKey);
        if (ciphertext.length > MAX_GROUP_COPY_CHARS) throw new Error(i18n.t('group.tooLong'));
        copies.push({ recipient_id: member.id, text: ciphertext, nonce });
      }

      try {
        const response = await requestWithFailover(`/api/groups/${groupId}/messages`, {
          method: 'post',
          data: { copies, attachments: uploadedIds },
          headers: authHeader(),
        });
        // The text and the files are returned as they were written, for instant display.
        return {
          id: response.data.id,
          group_id: Number(groupId),
          text,
          files: attachments,
          sender_id: myId,
          sender_username: group.members.find((member) => member.id === myId)?.username ?? '',
          timestamp: response.data.timestamp,
        };
      } catch (error) {
        if (error.response?.data?.code === 'members_changed' && attempt < 3) continue;
        throw groupError(error, 'errors.channelsUnavailable');
      }
    }
    throw new Error(i18n.t('errors.channelsUnavailable'));
  } catch (error) {
    discardUploads(uploadedIds);   // not awaited: the person should see "not sent" at once
    throw error;
  }
};

// Renames a group (admins only). The answer is the group.
export const renameGroup = async (groupId, name) => {
  try {
    const response = await requestWithFailover(`/api/groups/${groupId}`, {
      method: 'put',
      data: { name },
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw groupError(error, 'errors.changeGroup');
  }
};

// Adds people to a group (admins only). The answer is the group and "not_added": how many of the chosen people could not
// be added (their privacy settings do not allow it; the server does not say who).
export const addGroupMembers = async (groupId, userIds) => {
  try {
    const response = await requestWithFailover(`/api/groups/${groupId}/members`, {
      method: 'post',
      data: { user_ids: userIds },
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw groupError(error, 'errors.changeGroup');
  }
};

// Removes a person from a group: an admin can remove anybody, a member only himself (that is leaving). When the last
// person leaves, the group and its files are deleted ("group_deleted").
export const removeGroupMember = async (groupId, userId) => {
  try {
    const response = await requestWithFailover(`/api/groups/${groupId}/members/${userId}`, {
      method: 'delete',
      headers: authHeader(),
    });
    return response.data;
  } catch (error) {
    throw groupError(error, 'errors.changeGroup');
  }
};
