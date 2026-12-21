<div align="center">

# DodgeNet

**An end-to-end encrypted web messenger built to survive network censorship**

![Python](https://img.shields.io/badge/python-3.x-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/flask-backend-000000?logo=flask&logoColor=white)
![React](https://img.shields.io/badge/react-frontend-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/vite-build-646CFF?logo=vite&logoColor=white)
![libsodium](https://img.shields.io/badge/libsodium-crypto__box-4B8BBE)
![WebRTC](https://img.shields.io/badge/WebRTC-calls-333333?logo=webrtc&logoColor=white)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-orange.svg)](LICENSE)

**English** · [Русский](README.ru.md)

</div>

#### Stack:
- Python (Flask), PyJWT, SQLite
- React (Vite), React Router, i18next
- libsodium (`libsodium-wrappers`) for all encryption in the browser
- WebRTC, MediaRecorder and the Web Audio API for calls and voice messages
- CSS (custom properties, light and dark themes)

> [!NOTE]
> **Status: active development.** Registration, login, contacts, encrypted text messages, encrypted files and
> photos, voice messages, voice and video calls, live updates and notifications work. Private keys live in the
> browser's storage, so clearing it or switching devices makes old messages unreadable until the keys are restored
> from a backup file (**Settings → Security**). Everything was tested in Chromium; Safari and Firefox were not tested.

### Contents
- [Description](#description)
- [Features](#features)
- [What the server can and cannot see](#what-the-server-can-and-cannot-see)
- [Implementation](#implementation)
- [Calls and the address of the server](#calls-and-the-address-of-the-server)
- [Pages and components](#pages-and-components)
- [Install and start](#install-and-start)
- [Configuration](#configuration)
- [Limits](#limits)
- [Known limitations](#known-limitations)
- [License](#license)

### Description

DodgeNet is an end-to-end encrypted web messenger. It integrates a Flask (Python)-based REST API, a React (Vite) single-page frontend, and an SQLite database. Two aspects were treated as key requirements rather than optional extras during development: ensuring that messages remain unreadable to others even if the server is compromised or a database administrator accesses the data, and ensuring application resilience against network interference that blocks standard connections in highly restricted network environments. The failover architecture supports CDN fronting, allowing real CDN addresses to be added without structural changes (though automatic rotation among multiple active CDN providers is planned for the future and has not yet been implemented).

### Features

**Messaging**
- User registration and login; an X25519 key pair is generated in the browser during registration, and these keys never leave the device. After registration the person is logged in automatically.
- Adding contacts via username **without the other person's approval**, like in Telegram or WhatsApp. A contact is an entry in *your own* list (one record, `contacts(user_id, contact_id)`); the other person is not asked and not told. A stranger can only write to you: calling you and seeing your photo need you to have *him* in your contacts (or the setting "everyone"). Everybody you talk to is in the chat list, also a stranger who wrote first, and one button in the header of the chat adds him to your contacts or removes him again.
- End-to-end encrypted messages with the full conversation history, and decrypted snippets of the latest messages in the contact list (loading and decryption occur in a single network request per contact).
- **Live updates:** a new message appears in the open chat and in the contact list within a fraction of a second, without reloading the page.
- A message is shown in the chat immediately as "sending"; if the connection is lost it stays there as "not sent" with *Retry* and *Delete*, and the files uploaded for it are removed from the server again.

**Files, photos and voice**
- Up to 5 files per message, 10 MiB each. Every file is encrypted in the browser before the upload; photos are shown inline, other files are offered for download.
- **Voice messages:** record, listen before sending, send. Played in the chat with a player (position, time, download) and a **speed panel** (0.25×, 0.5×, 1×, 1.5×, 2×).
- Profile photos (shown only to the people in the owner's contacts); the browser resizes the image and removes its metadata before the upload.

**Calls**
- **Voice and video calls** between two contacts, directly between the browsers (WebRTC). Mute, camera on/off, "answer without video", ringing tones, a notification for a call that comes while the window is in the background. See [Calls and the address of the server](#calls-and-the-address-of-the-server).
- **A record of every call in the conversation** ("Outgoing call · 2:13", "Missed call", "Call declined", "Busy"), also for a person who was offline when the call was made: he sees it, with a notification, when he comes back.

**Settings** (sections: General, Account, Sound, Calls, Notifications, Privacy, Security)
- Language (12: Arabic, English, Finnish, French, German, Hindi, Armenian, Japanese, Portuguese, Russian, Spanish, Chinese; Arabic is shown right-to-left) and theme (system, light, dark).
- Choice of the microphone, speakers and camera, with a test of each; the choice is remembered on this device.
- Pop-up notifications, a message sound and the optional text of the message in a notification (off by default, see below).
- Change of the password; **backup and restore of the encryption keys** as a password-protected file.
- **Account:** change of the name and of the e-mail address (the password is asked for). The keys of the browser follow a change of the name, so the history stays readable on every device.
- **Privacy:** who may write to you (everyone / only contacts), who may add you to their contacts (everyone / nobody), who may call you (my contacts / everyone / nobody) and who sees your photo (my contacts / nobody) — "my contacts" always means the people *you* added, not the people who added you; **blocking** a person from the header of the chat, with a list of the blocked people in the settings. A person who is refused is never told why.

**Resilience**
- Connection status indicator ("channel secure" / "connection lost") in the sidebar, based on real requests, with the address that is currently used.
- The architecture ensures resilience against network blocking through the use of CDN frontends: the `requestWithFailover()` method retries requests by iterating through a configurable list of frontends; this structure allows for the substitution of actual CDN addresses without affecting the rest of the application.

### What the server can and cannot see

| The server stores or sees | The server never sees |
|---|---|
| who has an account, the public keys, who is a contact of whom, who is in which group (and the name of the group), your privacy settings and whom you blocked (the server has to enforce them) | passwords (only a hash), private keys |
| who wrote to whom, when, and roughly how big a message is | the text of a message, the names and types of attached files, whether something is a voice message or a record of a call |
| encrypted blobs of files and profile photos | the content of any file, the length of a voice message |
| that somebody sent a call signal to somebody, and when | the content of a call signal, the audio and video of a call (they do not pass through the server at all), whether a call took place and how long it lasted |

The profile photo is the one thing the server inspects: it checks that it is a plain WebP/JPEG/PNG of a sane size (so that a "photo" cannot be something else). Photos are visible only to the people in the owner's contacts, and are not encrypted, because the point of a profile photo is that others see it.

### Implementation

Each message is encrypted on the sender's device before being sent to the server using the `crypto_box` mechanism from the libsodium library (X25519 key exchange and XSalsa20-Poly1305 authenticated encryption). The Flask application handles authentication, routing, and storage of the ciphertext along with the nonce for each message; the server never gains access to the plaintext. Data storage relies on SQLite with five tables (`users`, `messages`, `contacts`, `attachments`, `events`) defined in `init_db.py`; the `CREATE TABLE IF NOT EXISTS` statements, and the small migrations for databases from older versions, are executed upon application startup.

**`backend/app.py`** contains the entire Flask API code. Authentication is implemented using JWT: the `/login` endpoint issues a token valid for 24 hours (`JWT_LIFETIME_HOURS` changes it), while the `token_required` decorator—wrapping most routes—reads the `Authorization: Bearer <token>` header (no other form is accepted), verifies the signature using `SECRET_KEY` with a fixed algorithm (HS256), requires the claims `exp`, `iat`, `iss`, `user_id` and `tv`, checks that the account still exists, and stores the authenticated user's ID in the `g` object (Flask's current request context). A token can also be cancelled before it expires: the claim `tv` is the account's `users.token_version` at the moment of issue, and a token works only while the two numbers are equal. `/api/logout` and `/api/change-password` raise `token_version`, so every token the account has been given (also on other devices) stops working at once; `/api/change-password` answers with a new token for the device that changed the password. The server does not start if `SECRET_KEY` is missing or shorter than 32 characters. The `/registration` endpoint stores the client-generated public key along with a password hash (created using the `generate_password_hash` function from the Werkzeug library; the password is never stored in plaintext). The `/api/send-message` endpoint accepts encrypted text and a nonce, storing them exactly as received, and checks that the receiver exists and takes messages from the sender (see below). The `/api/messages/<id>` endpoint returns the full conversation history (as encrypted messages) between the current user and another user, sorted by timestamp. The `/api/contacts` endpoint uses correlated subqueries to retrieve—in a single database call—both the encrypted text of the last message and its corresponding nonce for each contact. The `/api/user-key/<id>` endpoint allows the client to retrieve the recipient's public key before encrypting a message for them. Errors are answered with a stable `code` (for example `wrong_current_password`) and an English text; the client translates the code, so the server never needs to know the language of the person.

**`src/services/crypto.js`** acts as a wrapper for `libsodium-wrappers`: the `generateKeyPair()` function runs once during registration, `encryptMessage()` and `decryptMessage()` utilize `crypto_box_easy` and `crypto_box_open_easy` respectively, `encryptFile()` / `decryptFile()` use `crypto_secretstream` (see below), and several helper functions handle reading and writing the local key pair. The keys are stored per account (`privateKey_<username>`), so two accounts can be used in one browser. All keys and encrypted messages are transmitted as base64 strings, ensuring compatibility with JSON serialization and `localStorage` storage. The backup file for the keys (the form is `components/KeyBackup.jsx`, the encryption is in `crypto.js`) is encrypted with a key derived from a password (PBKDF2-SHA256, 600 000 rounds) and AES-256-GCM, using the browser's WebCrypto.

**The message envelope.** What is encrypted with `crypto_box` is not the bare text but a small JSON envelope, `{ v, text, files: [...] }` (`src/services/envelope.js`). Everything that describes a message lives inside it: the text, and for each attached file its id, its key, its name, type and size, for a voice message the marks `kind: "voice"` and its length, and for the record of a call the `call` field (see below). So the server learns none of it, and a new kind of content needs no change on the server. A message from an older version of the app (plain text) is still read.

**Files and photos.** Each file is encrypted separately, in the browser, with `crypto_secretstream_xchacha20poly1305` in chunks of 64 KiB and a random key that exists only inside the envelope. Because every chunk is authenticated, a changed, cut or reordered file is noticed. The ciphertext is uploaded to `POST /api/attachments` and stored in `backend/uploads/` under a random id. The upload comes before the message, so a file can be left without a message if the connection breaks between the two: therefore a file is "unclaimed" until the message that lists it is accepted (in one database transaction with the message). The client deletes what it uploaded when a send fails, and the server removes unclaimed files after an hour as a safety net.

**Voice messages.** `src/services/voice.js` records from the microphone with `MediaRecorder` (Opus, about 32 kbit/s, so a minute is about 160 KB, at most 10 minutes), and the recording goes the same way as any file. The recorded file has no length in its header, so the length is measured by a timer and written into the envelope, and the player (`components/AudioPlayer.jsx`) makes the browser find the real length once, to make the position slider work. The microphone is released as soon as the recording stops, however it stops (and when the page is left). One shared `AudioContext` serves the level indicator, the tests in the settings and the sounds (browsers allow only a few, and a new one per recording used to stop the indicator after several recordings).

**Live updates.** `GET /api/events` is a "long poll": the server keeps the request open for up to 25 seconds and answers as soon as there is an event for the person (a new message, a call signal), and the client asks again at once (`src/services/events.js`). It is an ordinary HTTP request, so it passes through a CDN or a proxy where WebSocket often does not, and it uses the same `requestWithFailover()` as everything else. Events are kept in the `events` table for 5 minutes and carry no message text: only who wrote and which message it is; the client then fetches and decrypts it. The client keeps a cursor, so a short break of the connection loses nothing, and after a long one the screens reload what they show. After a failure the client waits a little longer before every new try (up to 15 seconds), but tries at once when the browser reports that the network is back or the person returns to the tab.

**Account and privacy.** `PUT /api/profile` changes the name and the e-mail address. It always needs the current password (and is limited to 10 tries a minute, so it cannot be used to guess the password). A name is 2 to 32 characters: letters of any language, digits, dots, hyphens and underscores; names and e-mail addresses that differ only in capitals count as the same, also at registration (otherwise "Alice" could pose as "alice"). The e-mail address is not verified: there is no mail server, and nothing is sent to it. The keys are saved in the browser *per user name*, so a change of the name moves the keys of this browser to the new name (`renameKeys`); on another device, where they are still under the old name, the keys of the account are found at login by their public key (the one the server has) and moved (`adoptRenamedKeys`). A backup file of the keys keeps working, because it does not depend on the name. The privacy settings are four columns of `users` (`privacy_message`, `privacy_add`, `privacy_call`, `privacy_photo`) and a table `blocks`; `GET` and `PUT /api/privacy` read and change them, `POST /api/blocks` and `DELETE /api/blocks/<id>` block and unblock. The server enforces them: it refuses to take a message (and an upload for it) that the receiver does not accept; it treats a person who may not be added exactly like a person who does not exist; it neither shows nor announces a photo to somebody who may not see it; and it lets no call signal pass between two people when one of them has blocked the other. A refusal never tells *why* (a block and a privacy setting look the same to the one who is refused), except to the person who blocked and tries to write himself ("You blocked this person"). "Who may call me: nobody" cannot be seen by the server in an encrypted signal, so the browser marks the first signal of a call (`offer: true`), and the receiving browser also checks its own setting and answers as if it were busy. The defaults are what the app did before the settings existed.

**Groups (the server side; the screens come next).** Section "Groups" in `backend/app.py`. Every member gets his *own* copy of every message, encrypted in the browser of the sender with `crypto_box` exactly like a personal message, so a group has no key of its own: nothing is re-keyed when somebody joins or leaves, and nobody can write in the name of another member (a copy opens only with the keys of its real sender). The sender also makes a copy for himself, which is how he reads his own messages again. Tables: `chat_groups`, `chat_group_members` (role `admin` or `member`), `group_messages` (one row per message) and `group_message_copies` (one row per message and member). `POST /api/groups/<id>/messages` takes one copy for *every* current member and refuses the list (409 `members_changed`) if it does not match the members exactly, so a person who left gets no copies and a new member misses none; the client then asks for the members again and repeats. A member reads only the copies made for him: a person who joins later sees only what comes after that, and a person who leaves or is removed loses his copies. A group has at most 30 members. The creator is the only admin at first (adds and removes people, renames the group); when the last admin leaves, the member who joined first becomes one, and when the last person leaves the group is deleted. Who may add you to a group is a privacy setting, `group` (my contacts by default / everyone / nobody; "my contacts" are the people *you* added). The people it refuses are left out without a word about who and why (`not_added` is only a count). Sending is limited to 60 messages a minute and changes of a group to 20. The server sees the name of the group and who writes to it and when, never the text.

**The record of a call.** When a call ends, the person who *made* it writes one message into the conversation, with no text and no files and only `call: { outcome, duration, video }` in its envelope (`completed`, `missed`, `declined`, `busy` or `failed`, as the call looked to the caller). It is an ordinary encrypted message: both people see it, the one who was offline too, and the server cannot tell it from any other message. The reader's side decides how to word it: the same `missed` is "No answer" for the caller and "Missed call" for the other person, and `declined` is "Call declined" or "You declined the call". A call that never reached the other person (no microphone, "relay only" without a relay) and a call given up because both people called each other at the same moment leave no record. Only the caller writes, so there is exactly one record per call; if the caller's browser is closed during the call, there is none. The contact list shows the record as the preview, which is why `/api/contacts` also says who wrote the last message (`last_sender_id`).

**Notifications.** `components/Notifier.jsx` reacts to new messages: nothing if the chat is open and in front; a sound if the window shows something else; a sound, a pop-up and a counter in the tab title ("(2) DodgeNet") if the window is in the background. Pop-ups work while the page is open. Notifications of a *closed* page need "push", which passes every notification through a server of the browser's maker; that would tell a third party who writes to whom, so it is not used. The record of a call that has just ended makes no second noise: the person took part in the call, or was already rung. The text of the message in a pop-up is off by default, because pop-ups stay in the history of the operating system.

**Messages of the app.** The answers of the app ("Welcome, Anna!", "Incorrect login or password") are small notifications drawn by the app itself (`components/Toaster.jsx`, called through `services/toast.js`), not the `alert()` of the browser. `alert()` always shows the address of the page ("localhost:5173 says..."), blocks the page and cannot be translated or styled; a notification is translated, follows the light/dark theme, goes away by itself (a problem stays a little longer; the timer stops while the mouse is over it) and can be closed. The person never sees the raw text of the server or of the network library: a code of the server is shown as its translation (`serverErrors.*`), anything unknown as a short general sentence of the screen (`errors.*`), and the technical text goes to the browser console. The forms of the login, registration and password change have `noValidate`: the bubbles of the browser ("Please fill out this field") speak the language of the browser, so the check of empty fields is made by the app.

**Zoom on phones.** Mobile Safari and Chrome zoom the page in when a text field with a font smaller than 16px gets the focus, and do not always zoom back, so a part of the interface ends up outside of the screen. On touch screens (`@media (pointer: coarse)`) all fields therefore have 16px (the end of `App.css`). The viewport is not locked with `maximum-scale`: it would take the zoom by fingers away from people who need it.

**Animations, power saving and spell checking.** Settings, tab "Animations and battery". `services/power.js` decides whether the animations are on and writes it to `<html data-motion="reduced|full">`; `App.css` switches every `animation` and `transition` off for `reduced` (the same way as it already did for the system's `prefers-reduced-motion`, which still has priority). Animations are off when the person turned them off, or when the power saving is on: always ("On"), or in the "Auto" mode when the battery is not charging and is at 20% or less. The battery level is given to a page only by Chromium browsers (`navigator.getBattery`); in Firefox and Safari the "Auto" mode never switches on, and the settings page says so. All of these are settings of the device (localStorage, `services/settings.js`). Spell checking (General tab) is the `spellCheck` attribute of the message field: the browser underlines the words, and the language is chosen by the browser or the system, not by the app.

**Automatic download of media.** Settings, tab "Data", `services/autoload.js`. Photos and sound (voice messages and sound files) are downloaded without a tap when they are not larger than the chosen size: "Never", up to 1 MB, up to 5 MB, "Always" (the biggest attachment is 10 MiB). The size comes from the encrypted envelope, so it is known before anything is downloaded. By default photos are "Always" (as before) and sound is "up to 5 MB" (sound is now loaded in advance, so "play" starts at once). What is not downloaded shows a "Tap to load" button with the size. The decision is made once, when the message appears, so a photo that is already shown does not disappear when the battery gets low a minute later. It is not made for other files: saving a file to the disk is always the person's own action (and browsers block downloads that nobody asked for). The automatic download is also paused whatever the settings say when the power saving is on (see above) or when the data saver of the browser is on (`navigator.connection.saveData`, Chromium only); the settings page says which of the two it is.

**Downloads.** `services/downloads.js` saves an attachment to the device and keeps the list of this session. A file that is being saved is shown with a progress bar and a cancel button at the top of the column of the notifications (`Toaster.jsx`); the result is a notification ("Saved: ..."); the whole list, with "try again" for the cancelled and failed ones, is in Settings -> Data. The progress comes from `downloadAttachment(file, { signal, onProgress })` in `api.js`; cancelling aborts the request (the decryption that follows is short and is not interrupted, but nothing is saved after a cancel). Two ways to save (Settings -> Data): the downloads folder of the browser (an `<a download>` link; works everywhere) or "Ask where to save each file" (`showSaveFilePicker`, Chromium on a computer only; elsewhere the choice is disabled and the first way is used). The window is opened first and the file is downloaded after it, because the browser allows the window only right after the tap. If a download is cancelled or fails after the place was chosen, the browser may leave an empty file there. The list is only in memory: it is gone when the page is reloaded.

**Search in a chat.** The magnifier in the header of a chat opens a search bar (`ChatSearch.jsx`). The search runs in the browser, on the messages that are already decrypted (`services/search.js`): the server stores only encrypted data and cannot search it, and nothing about the search leaves the device. It looks in the text of the messages and in the names of attached files; voice messages, records of calls and messages that could not be decrypted have nothing to search in. Upper and lower case are the same, Latin letters with accents are the same as without ("cafe" finds "café"), "ё" is the same as "е"; other letters stay as they are ("й" is not "и"). The first result is the newest one, like in Telegram: the up arrow (or Enter) goes to older messages, the down arrow (or Shift+Enter) to newer ones, Escape closes the bar. The chat is scrolled to the result, which gets a frame, and the found words in the text are marked (`HighlightedText.jsx`). The search is only inside the open chat: a search in all chats would have to decrypt every conversation.

**The panel of a contact.** A tap on the photo or the name in the header of a chat opens a panel (`ContactPanel.jsx`) with everything that was sent in this conversation: the tabs "Photos", "Files", "Voice and audio" and "Links", in each of them by month (in the person's own time zone), the newest first. Like the search it reads the messages that are already decrypted in the browser (`services/shared.js`), so the server is not asked for anything. A tap on a file saves it (through the downloads list above), a voice message or a sound file is played in the panel itself (without the download in advance, so that a long list does not load everything at once), a link opens in a new tab (only `http` and `https` addresses become links, with `rel="noopener noreferrer"`; the app does not load the pages to show a preview, because that would tell the page's server who reads it). The button with the speech bubble closes the panel, scrolls the chat to the message and frames it for a moment. Escape closes the panel, Tab stays inside it. The photos are a grid of previews (see below); a tap opens a photo on the whole screen (`PhotoViewer.jsx`) with the arrows (keys, buttons or a swipe) to the neighbours, "save" and "show in chat".

**Previews of photos.** When a photo is sent, the browser of the sender makes a tiny copy of it (`makeThumbnail` in `image.js`: the longest side is 160 pixels, WebP, or JPEG where WebP cannot be written, at most 16K characters; if it does not fit, a smaller side is tried, and if it still does not fit the photo goes without a preview) and puts it into the file's record of the envelope as `thumb` (a `data:image/...` address; `envelope.js`). The preview travels inside the encrypted message, so the server cannot see it, and a receiver gets it together with the text, without one extra request: the grid of photos in the panel of a contact and the "Tap to load" tile in the chat show it at once, and the photo itself is downloaded only when it is needed. Re-encoding through a canvas also removes everything that was hidden in the original (camera, GPS). The receiver does not trust `thumb`: only a plain base64 `data:image/jpeg` or `data:image/webp` (no SVG) up to 24K characters, and only on a photo, is accepted; anything else is dropped and the photo stays valid. Photos sent before this existed, or by an older version of the app, have no preview: their tile in the grid shows only the size, and the photo is downloaded when it is opened. The envelope version stays 1: an older app ignores the field it does not know. The previews make every message with a photo 6-22 KB bigger, and the whole conversation is downloaded on every update, so a long conversation with many photos gets heavier; loading the history page by page would be the next step.

**`src/services/api.js`** serves as a central point for all network requests. Its key component is the `requestWithFailover()` function, which iterates through base URLs from a hardcoded `FRONTS` array—allowing four seconds per attempt for an ordinary request (more for an upload, and the live-updates request waits for as long as the server keeps it open)—until a response is received. The rationale is that if a direct connection to the backend is blocked, a request routed via a CDN (positioned in front of that same backend) might succeed; this avoids the scenario where the browser hangs while awaiting a response after a silent connection drop. Currently, the `FRONTS` array contains only a local development address. The status indicator is fed by the same function (`src/services/connection.js`), so it shows what really happens to the requests instead of guessing. Additionally, the `getMessage()` function retrieves the conversation partner's public key once per session and decrypts each message from the retrieved history on the client side before passing the data to the user interface.

A few design choices are worth explaining. I initially assumed blocked traffic could be routed through a forward proxy, but browser JavaScript has no such capability — a page can't instruct the browser to send a request through a SOCKS proxy. That ruled the idea out and pointed toward CDN fronting instead, which is just an ordinary HTTPS request to a reverse proxy that happens to relay traffic to my real backend, something a browser sandbox handles without any trouble. I also considered hiding the `FRONTS` list inside a `.env` file, but Vite inlines `VITE_*` variables directly into the built JS bundle at compile time, so an env file provides no more secrecy than hardcoding the array — I went with the simpler option since both are equally visible to anyone who opens the bundle. `requestWithFailover()` now distinguishes a genuine network failure from an ordinary 4xx response (a wrong password, a bad request): a 4xx answer means the server was reached and refused on purpose, so it is returned at once and does not trigger a retry on the next front, and it does not mark the connection as lost.

### Calls and the address of the server

A call is a direct connection between the two browsers (WebRTC); the sound and the picture are encrypted by the browsers (DTLS-SRTP) and **do not pass through this server at all**. The server only passes "signals" (an offer, an answer, network addresses to try, "hang up") between the two people, as events.

- **The signals are encrypted with the keys of the two people, exactly like messages** (`src/services/calls.js`). So the server cannot read them, and cannot make one up or change one: that would be a man-in-the-middle attack on the call, and a signal that cannot be verified is thrown away. The first signal of a call ("calling you") is accepted only if the person who is called allows it: by default he must have the caller in his contacts, with the settings "everyone" and "nobody" as the other choices. The signals that follow (answer, network addresses, hang-up) are passed on only while such a call exists (table `call_sessions`, renewed by every signal, forgotten after 6 hours without one), so a modified browser that calls the first signal "not the first" rings nobody. The server answers "no such user" to every refusal so that nobody can probe who exists; at most 240 signals a minute.
- **Replays are ignored.** Every call has a random id that is remembered, an offer carries the time of the sender, and an offer that reached the receiver late (the phone was off) does not ring: the server tells the age of an event by its own clock.
- **The addresses of the caller are held back until the callee answers.** Somebody who does not answer learns nothing about where the caller is, and the callee's browser does not even start looking for its addresses before the answer.
- **The address of this server is not part of a call.** Media goes between the two browsers, and the signals use the same HTTP route as messages (including the CDN fronts), so a call reveals nothing new about where the backend is. Two things can still reveal it, and both are about *people*, not the protocol: (1) if a STUN/TURN server is run on the same machine and put into the configuration, and (2) if the person who runs the backend makes or answers a call from the same network: the other person then sees *that person's* public address, which is the backend's address if it runs at home. Run a TURN server on **another** machine and turn on **"Hide my address (relay only)"** in Settings → Calls: then the other person sees only the relay. Without a configured relay this setting is locked, and a call never quietly falls back to a direct connection.
- **STUN and TURN** (`ICE_SERVERS`, `TURN_URLS`, `TURN_SECRET`, see [Configuration](#configuration)): nothing is configured by default, so calls work inside one network (for example the same Wi-Fi) and no third party learns anything. STUN lets calls work over the internet in most cases, but the STUN server sees the address of the person who asks. TURN is a relay for the cases where a direct connection is impossible (strict NAT, firewalls): it sees only encrypted packets, but all of them, so it needs a public address and bandwidth. Logins for TURN are temporary (6 hours), made by the server from a shared secret in the format that coturn's `use-auth-secret` checks; the secret never leaves the server. A tunnel for HTTP (cloudflared, ngrok) is not enough for calls: they use UDP.

### Pages and components

The files in `src/pages/*.jsx` each contain a single component representing a screen. `registration.jsx` and `login.jsx` handle authentication forms and pass data to `api.js`. `chatlist.jsx` displays a list of contacts (with photos and decrypted message previews) and allows users to add new contacts by username. `chat.jsx` is the actual chat screen: it compares `msg.sender_id` with the current user's ID (read from `localStorage`) and aligns messages (chat bubbles) to the left or right, keeps the "sending / not sent" messages, and has the composer (text, files, microphone) and the call buttons in its header. `profile.jsx` displays account information, the profile photo, and handles logging out. `changepassword.jsx` changes the password. `settings.jsx` is the settings in sections (the open section is in the address, `#audio`, `#calls`, `#data`, `#power`, ...). `App.jsx` connects all these components to `react-router-dom` routes and places them within a persistent sidebar (a bar at the top on a phone).

Components that are not screens: `ConnectionStatus.jsx` (the status in the sidebar; it replaced duplicate markup that had drifted out of sync), `Attachment.jsx` (a file, photo or voice message inside a bubble), `AudioPlayer.jsx` and `SpeedMenu.jsx` (the player and its speed panel), `VoiceBar.jsx` (recording and listening before sending), `Avatar.jsx`, `KeyBackup.jsx`, `CallOverlay.jsx` (the incoming call and the call window, shown on every page), `CallEntry.jsx` (the record of a call between the messages), `Toaster.jsx` (the notifications of the app instead of the browser's `alert()`, and the downloads in progress), `DownloadRow.jsx` (one line of the downloads list), `BlockButton.jsx` (block and unblock in the header of a chat), `RealtimeBridge.jsx` (starts and stops the live events with the login), `Notifier.jsx`, and `settings/*` (the sections of the settings). The logic lives in `src/services/` (`crypto`, `envelope`, `api`, `events`, `calls`, `voice`, `devices`, `audioContext`, `notifications`, `toast`, `power`, `autoload`, `downloads`, `search`, `shared`, `settings`, `connection`, `image`), small React hooks in `src/hooks/`.

### Install and start

**Backend**
1. `cd backend`
2. Create and activate virtual environment: `python -m venv venv`, then `source venv/bin/activate` (or `venv\Scripts\activate` on Windows). To exit the virtual environment: `deactivate`.
3. Install dependencies: `pip install -r requirements.txt`.
4. Copy `key.env.example` to `key.env` and set real value for `SECRET_KEY`.
5. `python app.py` — this command also runs `init_db()` on startup, creating the `dodgenet.db` file if it does not already exist (and adding what a database from an older version lacks), and removes old leftovers. The API runs at `http://localhost:5000`. The server must be able to handle several requests at once: Flask's development server does (it is threaded); behind another server, use threaded or asynchronous workers (for example `gunicorn --worker-class gthread`), because every logged-in person keeps one request open for the live updates.

**Frontend**
1. `cd dodgenet`
2. `npm install`
3. `npm run dev` and open the local URL displayed in the console (by default in Vite, this is `http://localhost:5173`). `npm run build` makes the production files, `npm run lint` checks the code.

**HTTPS.** Browsers allow the microphone, the camera and notifications only on pages served over HTTPS (`localhost` counts as secure). Over plain HTTP on another address, recording, calls and notifications are not available, and the app says so.

`backend/uploads/` holds the encrypted files and is in `.gitignore`.

### Configuration

`backend/key.env` (never committed):

| Setting | Meaning |
|---|---|
| `SECRET_KEY` | Required, at least 32 random characters (`python -c "import secrets; print(secrets.token_hex(32))"`); the server does not start without it. Signs the login tokens. |
| `JWT_LIFETIME_HOURS` | Optional. How long a login stays valid, in hours. 24 by default. |
| `ICE_SERVERS` | Optional. A JSON list for calls, for example `[{"urls": "stun:stun.example.org:3478"}]` (STUN, or TURN with a fixed login). |
| `TURN_URLS` | Optional. Comma-separated addresses of a TURN server (coturn with `use-auth-secret`), for example `turn:turn.example.org:3478?transport=udp`. |
| `TURN_SECRET` | The shared secret of that TURN server. Needed together with `TURN_URLS`. |

The addresses of the fronts for the browser are in `dodgenet/src/services/api.js` (`FRONTS`).

### Limits

| | |
|---|---|
| Files per message / size of a file | 5 / 10 MiB |
| Voice message | 10 minutes (about 1.6 MB) |
| Profile photo | 256 KB, 1024 px (the browser makes it 256×256) |
| User name | 2 to 32 characters |
| A call rings | 45 seconds |
| Events are kept | 5 minutes |
| Unclaimed uploads are removed after | 1 hour |

### Known limitations

- Calls are one person to one person. The record of a call is written by the caller's browser: if it is closed during the call, no record is made. An older version of the app shows a record of a call as an unsupported message.
- Pop-up notifications work only while the page is open (see above), and some mobile browsers allow notifications only through a service worker.
- Anyone who knows your name can add you to *his* contacts, unless you set "Who can add me to contacts" to Nobody. That gives him nothing more than any stranger has: by default he can write to you, but he cannot call you or see your photo (and, once groups exist, not add you to one). A stranger can still write to you until you choose "Only my contacts" for "Who can write to me"; you can block him from the header of the chat. Existing accounts keep their old contacts, which were stored in both directions, so those people stay contacts of each other.
- Most translations of the interface were made by machine and should be checked by native speakers.
- Keys live in the browser: back them up (Settings → Security) before clearing the browser's data or changing the device.
- Not tested in Safari and Firefox. A voice message recorded in one browser may not play in an old Safari (it says so and offers the download).

### License

See [LICENSE](LICENSE).
