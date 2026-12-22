// Small things about groups that several screens need. The server side is the section "Groups" in backend/app.py.

// The same limit as MAX_GROUP_MEMBERS in the backend (the server is the one that enforces it): used to tell the person
// before the request, not after it.
export const MAX_GROUP_MEMBERS = 30;

// The longest copy of a message that the server takes (MAX_GROUP_COPY_CHARS in the backend), in characters of the
// encrypted text. A message with the text, up to five previews of photos and the keys of the files is far below it;
// only a huge text is not.
export const MAX_GROUP_COPY_CHARS = 256 * 1024;

// The colour of the name above a message of another member: the same name always gets the same colour, and it is light
// enough to be read on both the light and the dark bubbles.
export function senderColor(name) {
  let hue = 0;
  for (const ch of String(name ?? '')) hue = (hue * 31 + ch.codePointAt(0)) % 360;
  return `hsl(${hue} 55% 45%)`;
}
