import { isInlineAudio, isInlineImage } from './envelope';

// What a conversation has in it besides the plain text: files, voice messages and sound, links. All of it is read from the
// messages that are already decrypted in the browser (the server cannot see inside them), so nothing is asked from the
// server and nothing about it leaves the device.

// The time of a message in milliseconds. The server writes it as "2026-12-17 14:30:05" (UTC, without a zone mark).
export function messageTime(message) {
  const raw = String(message.timestamp ?? '').trim();
  if (!raw) return null;
  const hasZone = /(?:Z|[+-]\d\d:?\d\d)$/i.test(raw);
  const parsed = Date.parse(hasZone ? raw : `${raw.replace(' ', 'T')}Z`);
  return Number.isNaN(parsed) ? null : parsed;
}

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+/giu;

function count(text, char) {
  return text.split(char).length - 1;
}

// "(see https://example.com/a)." -> "https://example.com/a": the punctuation of the sentence is not a part of the address,
// but a closing bracket that has its opening one inside the address is ("https://en.wikipedia.org/wiki/Go_(game)").
function trimAddress(raw) {
  let url = raw;
  for (;;) {
    const last = url.at(-1);
    if (last && /[.,;:!?'"»”’\]}>]/u.test(last)) url = url.slice(0, -1);
    else if (last === ')' && count(url, ')') > count(url, '(')) url = url.slice(0, -1);
    else break;
  }
  return url;
}

// The addresses in a text: [{ href, host }]. Only http and https: nothing else is ever made a link.
export function extractLinks(text) {
  const links = [];
  const seen = new Set();
  for (const match of String(text ?? '').matchAll(URL_PATTERN)) {
    const address = trimAddress(match[0]);
    const href = /^www\./i.test(address) ? `https://${address}` : address;
    let url;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname.includes('.')) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    links.push({ href: url.href, host: url.hostname.replace(/^www\./, '') });
  }
  return links;
}

// { photos, files, audio, links }, each newest first.
//   photos  { key, messageId, time, file } (file.thumb is the preview, when the photo has one)
//   files   everything else that is attached, the same shape
//   audio   voice messages and sound files, the same shape
//   links   { key, messageId, time, href, host }
export function collectShared(messages) {
  const photos = [];
  const files = [];
  const audio = [];
  const links = [];
  for (const message of messages) {
    if (message.decrypt_failed || message.unsupported || message.call) continue;
    const time = messageTime(message);
    for (const file of message.files ?? []) {
      const item = { key: `${message.id}:${file.id}`, messageId: message.id, time, file };
      let group = files;
      if (isInlineImage(file)) group = photos;
      else if (file.kind === 'voice' || isInlineAudio(file)) group = audio;
      group.push(item);
    }
    extractLinks(message.text).forEach((link, index) => {
      links.push({ key: `${message.id}:link${index}`, messageId: message.id, time, ...link });
    });
  }
  return { photos: photos.reverse(), files: files.reverse(), audio: audio.reverse(), links: links.reverse() };
}

// Items (newest first) in groups by month of the person's own time zone: [{ key, label, items }].
export function groupByMonth(items, locale) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' });
  } catch {
    formatter = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  }
  const groups = [];
  for (const item of items) {
    const date = item.time == null ? null : new Date(item.time);
    const key = date ? `${date.getFullYear()}-${date.getMonth()}` : 'unknown';
    let group = groups.at(-1);
    if (!group || group.key !== key) {
      group = { key, label: date ? formatter.format(date) : '', items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

// "17 Dec, 14:30" in the language of the app.
export function formatDay(time, locale) {
  if (time == null) return '';
  const options = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  try {
    return new Intl.DateTimeFormat(locale, options).format(new Date(time));
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(new Date(time));
  }
}
