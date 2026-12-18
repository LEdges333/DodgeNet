// Message envelope.
//
// Everything that goes into a message is put into one small JSON document BEFORE encryption:
//
//   { "v": 1, "text": "optional caption", "files": [ { id, key, name, mime, size, kind?, duration?, thumb? }, ... ], "call"?: { outcome, duration, video } }
//   (kind: "voice" and duration, in seconds, mark a voice message; thumb is a tiny preview of a photo, see below)
//
// - text and files are both optional, but a message needs at least one of them;
// - for every file: `id` is the encrypted file on the server, `key` decrypts it, and the name, type and
//   size are known only to the two people in the conversation (the server sees none of them);
// - "v" is the format version, so the envelope can grow later without breaking old messages.
// - `thumb` is a tiny preview of a photo (about 160 pixels, a few KB) as a "data:image/..." address. It travels inside the
//   encrypted envelope, so the grid of photos of a conversation can be shown without downloading the photos themselves.
//   It is optional: photos sent before it existed, or by an older version of the app, have none.
//
// Messages written before envelopes existed are plain strings; parseEnvelope() shows them as text.
//
// The sender controls everything inside a received envelope, so parseEnvelope() validates it strictly.

export const ENVELOPE_VERSION = 1;
export const MAX_FILES_PER_MESSAGE = 5;
export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MiB (original file, before encryption)

const ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;      // a 32-byte key in URL-safe base64 without padding
const MAX_NAME_LENGTH = 100;
const MAX_MIME_LENGTH = 100;
const MIME_PATTERN = /^[\w.+-]+\/[\w.+-]+$/;

// A preview is shown in an <img>, so only the formats that cannot carry a script (no SVG) and only a plain base64 body.
export const MAX_THUMB_LENGTH = 24 * 1024;   // characters of the address (about 18 KB of picture): a preview is small
const THUMB_PATTERN = /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

// Images that are shown inside the chat. SVG is deliberately not here: it can contain scripts.
export const INLINE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export function isInlineImage(file) {
  return INLINE_IMAGE_TYPES.includes(file.mime);
}

// Sound that is played inside the chat (a player instead of a plain file card). Only formats that browsers
// play natively, and only by their plain type: parameters such as ";codecs=opus" are not part of the type here.
export const INLINE_AUDIO_TYPES = [
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav',
  'audio/aac', 'audio/flac', 'audio/x-m4a',
];

export function isInlineAudio(file) {
  return INLINE_AUDIO_TYPES.includes(file.mime);
}

// A voice message is an audio attachment recorded in the app. It is marked with kind: "voice" and carries its
// length (the recorded file itself has no usable length in its header).
export const MAX_VOICE_SECONDS = 600;

// A file name comes from another person: remove path parts and characters that are unsafe in file names.
export function sanitizeFileName(name) {
  const cleaned = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '') // control and bidi-override characters
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  const shortened = cleaned.length > MAX_NAME_LENGTH ? cleaned.slice(0, MAX_NAME_LENGTH).trim() : cleaned;
  return shortened || 'file';
}

// A record of a call in the conversation ("missed call", "call 2:13") is a message that has no text and no files, only
// this: { outcome, duration (seconds), video }. It is written, once, by the person who made the call. `outcome` is how
// the call looked to the caller: completed (it was connected), missed (nobody answered), declined, busy, failed.
export const CALL_OUTCOMES = ['completed', 'missed', 'declined', 'busy', 'failed'];
const MAX_CALL_SECONDS = 24 * 3600;

export function buildEnvelope(text, files = [], call = null) {
  const data = { v: ENVELOPE_VERSION, text: text || '', files };
  if (call) data.call = { outcome: call.outcome, duration: Math.round(call.duration || 0), video: call.video === true };
  return JSON.stringify(data);
}

const UNSUPPORTED = { text: '', files: [], unsupported: true };

function validFile(f) {
  return (
    f && typeof f === 'object' &&
    typeof f.id === 'string' && ID_PATTERN.test(f.id) &&
    typeof f.key === 'string' && KEY_PATTERN.test(f.key) &&
    typeof f.name === 'string' &&
    typeof f.mime === 'string' && f.mime.length <= MAX_MIME_LENGTH && MIME_PATTERN.test(f.mime) &&
    Number.isInteger(f.size) && f.size > 0 && f.size <= MAX_FILE_SIZE
  );
}

// Returns { text, files, unsupported }. It never throws.
export function parseEnvelope(plaintext) {
  let data;
  try {
    data = JSON.parse(plaintext);
  } catch {
    return { text: String(plaintext ?? ''), files: [], unsupported: false }; // old plain-text message
  }

  const isEnvelope = data && typeof data === 'object' && !Array.isArray(data) && typeof data.v === 'number';
  if (!isEnvelope) {
    // valid JSON, but not ours (for example the old message "123" or "null"): it is plain text
    return { text: String(plaintext ?? ''), files: [], unsupported: false };
  }

  if (data.v !== ENVELOPE_VERSION) return UNSUPPORTED;       // written by a newer version of the app
  if (data.text !== undefined && typeof data.text !== 'string') return UNSUPPORTED;
  const rawFiles = data.files ?? [];
  if (!Array.isArray(rawFiles) || rawFiles.length > MAX_FILES_PER_MESSAGE) return UNSUPPORTED;
  if (!rawFiles.every(validFile)) return UNSUPPORTED;

  let call = null;
  if (data.call !== undefined) {
    const c = data.call;
    if (!c || typeof c !== 'object' || !CALL_OUTCOMES.includes(c.outcome)) return UNSUPPORTED;
    const seconds = Number.isFinite(c.duration) && c.duration >= 0 && c.duration <= MAX_CALL_SECONDS ? Math.round(c.duration) : 0;
    call = { outcome: c.outcome, duration: seconds, video: c.video === true };
  }

  const text = data.text ?? '';
  const files = rawFiles.map((f) => {
    const file = { id: f.id, key: f.key, mime: f.mime, size: f.size, name: sanitizeFileName(f.name) };
    // optional voice-message fields; anything wrong with them just makes it an ordinary audio file
    if (
      f.kind === 'voice' && INLINE_AUDIO_TYPES.includes(f.mime) &&
      Number.isFinite(f.duration) && f.duration > 0 && f.duration <= MAX_VOICE_SECONDS + 5
    ) {
      file.kind = 'voice';
      file.duration = Math.round(f.duration * 10) / 10;
    }
    // the optional preview of a photo; a wrong one is simply dropped, the photo itself is still fine
    if (
      INLINE_IMAGE_TYPES.includes(f.mime) &&
      typeof f.thumb === 'string' && f.thumb.length <= MAX_THUMB_LENGTH && THUMB_PATTERN.test(f.thumb)
    ) {
      file.thumb = f.thumb;
    }
    return file;
  });
  if (!text && files.length === 0 && !call) return UNSUPPORTED;       // an empty message cannot be valid

  return { text, files, call, unsupported: false };
}
