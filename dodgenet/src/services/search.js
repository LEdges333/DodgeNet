// Search inside one conversation. It works on the messages that are already decrypted in the browser: the server
// only stores encrypted data and cannot search it, and nothing about the search ever leaves the device.
//
// The words are compared "folded": upper and lower case are the same, the Latin letters with accents are the same
// as without ("cafe" finds "café"), and the Russian "ё" is the same as "е". Other letters stay as they are
// (in particular "й" is not "и").

const LATIN_MARKS = /([a-z])[\u0300-\u036f]+/g;

function foldChar(ch) {
  return ch
    .toLowerCase()
    .replace(/\u0451/g, '\u0435')      // ё -> е
    .normalize('NFD')
    .replace(LATIN_MARKS, '$1')        // e + accent -> e (only for Latin letters)
    .normalize('NFC');
}

// The folded text and, for every character of it, where it was in the original text (a character can become
// two ("İ") or none changes its length, so the places are kept to show the hit in the original).
function fold(text) {
  const source = text.normalize('NFC');
  let folded = '';
  const starts = [];
  const ends = [];
  let index = 0;
  for (const ch of source) {              // by whole characters, an emoji is not cut in half
    const out = foldChar(ch);
    for (let i = 0; i < out.length; i += 1) {
      starts.push(index);
      ends.push(index + ch.length);
    }
    folded += out;
    index += ch.length;
  }
  return { source, folded, starts, ends };
}

export function foldQuery(query) {
  return fold(query.trim()).folded;
}

// Every place where the (folded) query is in the text: { text, ranges: [[from, to], ...] }.
// `text` is the text in the form the ranges belong to (composed, NFC); show this one, not the original.
export function findRanges(text, foldedQuery) {
  const { source, folded, starts, ends } = fold(text ?? '');
  const ranges = [];
  if (foldedQuery) {
    let from = folded.indexOf(foldedQuery);
    while (from !== -1) {
      const to = from + foldedQuery.length;
      ranges.push([starts[from], ends[to - 1]]);
      from = folded.indexOf(foldedQuery, to);
    }
  }
  return { text: source, ranges };
}

// The messages of a conversation (oldest first) that contain the query in the text or in a name of an attached file.
// Returns { ids, hits }: the ids in the order of the conversation, and for each id the hits in its text.
// A message that could not be decrypted, a message from a newer version of the app and the records of calls
// have nothing to search in.
export function searchMessages(messages, query) {
  const foldedQuery = foldQuery(query ?? '');
  const ids = [];
  const hits = new Map();
  if (!foldedQuery) return { ids, hits };

  for (const message of messages) {
    if (message.decrypt_failed || message.unsupported || message.call) continue;

    const inText = message.text ? findRanges(message.text, foldedQuery) : { text: '', ranges: [] };
    const inFileName = (message.files ?? []).some((file) => findRanges(file.name, foldedQuery).ranges.length > 0);
    if (inText.ranges.length === 0 && !inFileName) continue;

    ids.push(message.id);
    hits.set(message.id, inText);
  }
  return { ids, hits };
}
