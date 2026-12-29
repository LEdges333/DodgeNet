import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
import jwt
import datetime
from flask import Flask, request, jsonify, g, send_file
from flask_cors import CORS
from dotenv import load_dotenv
from functools import wraps
from werkzeug.security import generate_password_hash, check_password_hash
from account_rules import (
    normalize_username, username_problem, username_skeleton, password_problem, MESSAGES as RULE_MESSAGES,
)
from init_db import init_db, DB_NAME, DATA_DIR

app = Flask(__name__)
CORS(app) 




load_dotenv("key.env")
SECRET_KEY = os.getenv('SECRET_KEY')
# A short or missing key would make every login token forgeable (or break login), so the server refuses to start.
if not SECRET_KEY or len(SECRET_KEY) < 32:
    raise RuntimeError(
        "SECRET_KEY in backend/key.env is missing or shorter than 32 characters. "
        "Generate one: python -c \"import secrets; print(secrets.token_hex(32))\""
    )
app.config['SECRET_KEY'] = SECRET_KEY

# Login tokens (JWT). A token is valid while it is not expired AND its "tv" (token version) equals
# users.token_version in the database. Raising that number (logout, password change) cancels every
# token the account has been given so far.
JWT_ISSUER = "dodgenet"
JWT_LIFETIME = datetime.timedelta(hours=int(os.getenv('JWT_LIFETIME_HOURS', '24')))

# Encrypted attachments are stored here, one file per attachment, named by its random id.
UPLOAD_DIR = os.path.join(DATA_DIR or os.path.dirname(os.path.abspath(__file__)), 'uploads')

# The client limits a file to 10 MiB; the encrypted file is a little bigger (24-byte header
# + 17 bytes per 64 KiB chunk), so the server limit leaves 64 KiB of room for that overhead.
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 + 64 * 1024
app.config['MAX_CONTENT_LENGTH'] = MAX_ATTACHMENT_BYTES   # Flask answers 413 for anything bigger

ATTACHMENT_ID_PATTERN = re.compile(r'^[A-Za-z0-9_-]{16,64}$')

# A message may contain at most this many files (the client has the same limit).
MAX_ATTACHMENTS_PER_MESSAGE = 5

def attachment_id_list(value):
    """The ids of the files of a message from the request, or None if the list is not valid (not a list, too long,
    a repeated id, or something that cannot be an id)."""
    ids = value or []
    if (not isinstance(ids, list) or len(ids) > MAX_ATTACHMENTS_PER_MESSAGE
            or len(set(map(str, ids))) != len(ids)
            or not all(isinstance(i, str) and ATTACHMENT_ID_PATTERN.match(i) for i in ids)):
        return None
    return ids


# An upload that is not part of a sent message after this time is a leftover (the connection was lost between
# the upload and the message, the browser was closed...) and is deleted. A normal send needs seconds.
ORPHAN_ATTACHMENT_TTL_MINUTES = 60
ORPHAN_CLEANUP_INTERVAL_SECONDS = 600   # how often the cleanup may run while the server is busy
_last_orphan_cleanup = 0.0

# Events (see the "events" table in init_db.py). A client keeps one request open ("long polling"): the server answers
# as soon as there is something for it, or with an empty list after MAX_EVENT_WAIT_SECONDS, and the client asks again.
# This works through a CDN or any proxy (an ordinary request), unlike WebSocket.
EVENT_TTL_MINUTES = 5
MAX_EVENT_WAIT_SECONDS = 25
EVENT_CHECK_INTERVAL_SECONDS = 0.25
EVENT_CLEANUP_INTERVAL_SECONDS = 60
_last_event_cleanup = 0.0

# A waiting request holds a server thread (and a database connection) for up to MAX_EVENT_WAIT_SECONDS, and the server
# notices that the browser has gone only when it answers. A person needs one such request at a time; a reload or a second
# tab leaves one more for a moment. Without a limit one token could open requests until the server has no threads left.
# So at most MAX_POLLS_PER_USER requests of one person wait at the same time, and a new one ENDS THE OLDEST at once
# (that one answers with "superseded": true): the newest request is the one that is still wanted, so nobody is refused,
# a reload included. The count is kept in the memory of the process: with several worker processes the limit is per
# process (the advice for SQLite is one process with threads anyway).
MAX_POLLS_PER_USER = 2
_polls = {}                         # user id -> the waiting requests, oldest first; each one is {"superseded": False}
_polls_lock = threading.Lock()

# Contacts. A contact is an entry in the OWN list of a person (table contacts: user_id has contact_id in his list). Adding
# somebody needs no approval and the other person is not told, like in Telegram or WhatsApp. "My contacts" in the settings
# below always means the people I added, never the people who added me. So a stranger (somebody who only added me, or
# who just wrote to me) gets what the settings give to "everyone" - by default only the right to write.
#
# Privacy. What a person allows others to do; the values are the only ones accepted, the first one is the default.
#   message: who may write to me      everyone | contacts
#   add:     who may add me           everyone | nobody       (adding is by user name; "nobody" = cannot be found by name)
#   call:    who may call me          contacts | everyone | nobody
#   photo:   who sees my photo        contacts | nobody
#   group:   who may add me to groups contacts | everyone | nobody
# A person can also block somebody: that person can then neither write, nor call, nor add him, nor see his photo.
# A refusal never tells why, and "this person does not want to be added" looks exactly like "no such user".
PRIVACY_OPTIONS = {
    "message": ("everyone", "contacts"),
    "add": ("everyone", "nobody"),
    "call": ("contacts", "everyone", "nobody"),
    "photo": ("contacts", "nobody"),
    "group": ("contacts", "everyone", "nobody"),
}

# User names and e-mail addresses (registration and changes). The rules for names and passwords are in account_rules.py.
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MAX_EMAIL_LENGTH = 254
PROFILE_CHECKS_PER_MINUTE = 10       # changing the name or e-mail asks for the password: no guessing it here
_profile_check_times = {}

# Calls. The audio and video of a call never touch this server: the two browsers connect to each other (WebRTC).
# The server only passes the "signals" of the call ("calling you", "I accept", network addresses to try) from one
# person to the other, as events. The signals are encrypted in the browser with the keys of the two people (like
# messages), so the server cannot read them and cannot forge or change them.
MAX_CALL_SIGNAL_CHARS = 64 * 1024
CALL_SIGNALS_PER_MINUTE = 240     # a call is an offer, an answer and a few dozen network addresses
TURN_CREDENTIAL_TTL_SECONDS = 6 * 3600
# The first signal of a call ("calling you") is checked against the settings of the person who is called. The signals
# that follow it (answer, network addresses, "hang up") are passed on only while such a call exists: a record in the
# table call_sessions, renewed by every signal and forgotten after this many hours without one.
CALL_SESSION_HOURS = 6
_call_signal_times = {}           # user id -> when the latest signals were sent (memory of this process is enough)

# Profile photo: the browser sends a 256x256 image of a few tens of KB. The server still checks everything,
# because a modified client could send anything.
MAX_AVATAR_BYTES = 256 * 1024
MAX_AVATAR_SIDE = 1024   # pixels; protects the browsers of other users from huge images ("decompression bombs")


def image_info(data):
    """Returns (mime_type, width, height) for a JPEG, PNG or WebP image, or None if data is not one of them.

    Only the headers are read; the image is not decoded. The result is based on the content itself,
    never on what the client says the file is.
    """
    try:
        # PNG: 8-byte signature, then the IHDR chunk with the size
        if data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR':
            return 'image/png', int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')

        # JPEG: a sequence of segments; the size is in the first "start of frame" segment
        if data[:3] == b'\xff\xd8\xff':
            i = 2
            while i + 4 <= len(data):
                if data[i] != 0xFF:
                    return None
                marker = data[i + 1]
                if marker == 0xFF:            # padding byte
                    i += 1
                    continue
                if marker == 0x01 or 0xD0 <= marker <= 0xD8:   # segments without a length
                    i += 2
                    continue
                if marker == 0xD9:            # end of image before any frame header
                    return None
                length = int.from_bytes(data[i + 2:i + 4], 'big')
                is_frame = 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC)
                if is_frame:
                    height = int.from_bytes(data[i + 5:i + 7], 'big')
                    width = int.from_bytes(data[i + 7:i + 9], 'big')
                    return 'image/jpeg', width, height
                i += 2 + length
            return None

        # WebP: RIFF container; lossy (VP8), lossless (VP8L) or extended (VP8X)
        if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
            kind = data[12:16]
            if kind == b'VP8 ' and data[23:26] == b'\x9d\x01\x2a':
                width = int.from_bytes(data[26:28], 'little') & 0x3FFF
                height = int.from_bytes(data[28:30], 'little') & 0x3FFF
                return 'image/webp', width, height
            if kind == b'VP8L' and data[20] == 0x2F:
                bits = int.from_bytes(data[21:25], 'little')
                return 'image/webp', (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
            if kind == b'VP8X' and len(data) >= 30:
                width = int.from_bytes(data[24:27], 'little') + 1
                height = int.from_bytes(data[27:30], 'little') + 1
                return 'image/webp', width, height
    except IndexError:
        pass
    return None


# For quick access to fields by name: user['password_hash']
def get_db_connection():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row  
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


# Uniform error response: {"code": ..., "message": ...}
# "code" is a stable machine-readable identifier; the client uses it to show the error in the
# user's language. "message" is an English fallback for logs and for clients that do not know the code.
# If you change a code here, change the matching key in dodgenet/src/locales/*.json ("serverErrors").
def api_error(code, message, status):
    return jsonify({"code": code, "message": message}), status


# Issuing a login token. "tv" is the account's token_version at the moment of issue (see token_required).
def issue_token(user_id, username, token_version):
    now = datetime.datetime.now(datetime.timezone.utc)
    payload = {
        "user_id": user_id,
        "username": username,
        "tv": token_version,
        "iss": JWT_ISSUER,
        "iat": now,
        "exp": now + JWT_LIFETIME,
        "jti": secrets.token_urlsafe(16),
    }
    return jwt.encode(payload, app.config['SECRET_KEY'], algorithm='HS256')


# Checking validity of user token
def token_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        # Only "Authorization: Bearer <token>" is accepted
        parts = request.headers.get('Authorization', '').split()
        if len(parts) != 2 or parts[0].lower() != "bearer":
            return api_error("token_missing", "The token is missing!", 401)

        try:
            payload = jwt.decode(
                parts[1],
                app.config['SECRET_KEY'],
                algorithms=["HS256"],          # the algorithm is fixed: a token cannot choose its own ("none" etc.)
                issuer=JWT_ISSUER,
                leeway=10,                     # seconds of allowed difference between the clocks
                options={"require": ["exp", "iat", "iss", "user_id", "tv"]},
            )
        except jwt.ExpiredSignatureError:
            return api_error("token_expired", "The token has expired. Login again!", 401)
        except jwt.InvalidTokenError:
            return api_error("token_invalid", "The token is not valid!", 401)

        # The account must still exist and the token must not be cancelled (logout, password change)
        conn = get_db_connection()
        row = conn.execute("SELECT token_version FROM users WHERE id = ?", (payload["user_id"],)).fetchone()
        conn.close()
        if row is None or row["token_version"] != payload["tv"]:
            return api_error("token_invalid", "The token is not valid!", 401)

        g.user_id = payload["user_id"]
        return f(*args, **kwargs)
    return decorated



# Messages

@app.route("/api/send-message", methods=["POST"])
@token_required
def send_message():
    data = request.json or {}
    receiver_id = data.get("receiver_id")
    text = data.get("text")       
    nonce = data.get("nonce")

    if not receiver_id or not text or not nonce:
        return api_error("message_fields_required", "Recipient, text and nonce mandatory", 400)
    try:
        receiver_id = int(receiver_id)
    except (TypeError, ValueError):
        return api_error("user_not_found", "User not found", 404)

    # Files uploaded for this message. The server cannot see inside the encrypted message, so the client lists
    # their ids here: the message and the files are tied together, and the files stop being "leftovers".
    attachment_ids = attachment_id_list(data.get("attachments"))
    if attachment_ids is None:
        return api_error("attachment_invalid", "An attachment is not valid or was already used", 400)

    conn = get_db_connection()
    cursor = conn.cursor()
    refusal = message_refusal(conn, g.user_id, receiver_id)
    if refusal:
        conn.close()
        return refusal
    cursor.execute(
        "INSERT INTO messages (sender_id, receiver_id, text, nonce) VALUES (?, ?, ?, ?)",
        (g.user_id, receiver_id, text, nonce)
    )
    message_id = cursor.lastrowid

    # Every file must be an unclaimed upload of this user for this recipient. All or nothing: if one is wrong,
    # the message is not stored either.
    for attachment_id in attachment_ids:
        claimed = cursor.execute(
            "UPDATE attachments SET claimed = 1 "
            "WHERE id = ? AND uploader_id = ? AND recipient_id = ? AND group_id IS NULL AND claimed = 0",
            (attachment_id, g.user_id, receiver_id)
        )
        if claimed.rowcount != 1:
            conn.rollback()
            conn.close()
            return api_error("attachment_invalid", "An attachment is not valid or was already used", 400)

    # Tell the receiver, in the same transaction: either both the message and the event exist, or neither does.
    sender = cursor.execute("SELECT username FROM users WHERE id = ?", (g.user_id,)).fetchone()
    add_event(conn, receiver_id, "message", {
        "from": g.user_id,
        "from_username": sender["username"] if sender else "",
        "message_id": message_id,
    })

    conn.commit()
    conn.close()

    return jsonify({"id": message_id, "sender_id": g.user_id, "receiver_id": receiver_id, "text": text, "nonce": nonce}), 201



# History of correspondence with user 

@app.route("/api/messages/<int:other_user_id>", methods=["GET"])
@token_required
def get_messages(other_user_id):
    conn = get_db_connection()
    messages = conn.execute("""
        SELECT id, sender_id, receiver_id, text, nonce, timestamp
        FROM messages
        WHERE (sender_id = ? AND receiver_id = ?)
           OR (sender_id = ? AND receiver_id = ?)
        ORDER BY timestamp ASC, id ASC  -- id breaks ties: timestamp has 1 second resolution
    """, (g.user_id, other_user_id, other_user_id, g.user_id)).fetchall()
    conn.close()

    return jsonify([
        {
            "id": m["id"],
            "sender_id": m["sender_id"],
            "receiver_id": m["receiver_id"],
            "text": m["text"],
            "nonce": m["nonce"],
            "timestamp": m["timestamp"],
        }
        for m in messages
    ]), 200


# contacts user

# The chat list: the people in my contacts AND everybody I have a conversation with. A stranger who wrote to me is not
# in my contacts, but the conversation has to be there.
#   is_contact  I have this person in my contacts
@app.route("/api/contacts", methods=["GET"])
@token_required
def contactsUser():

    conn = get_db_connection()

    contacts = conn.execute("""
        SELECT
            u.id,
            u.username,
            CASE WHEN u.avatar IS NULL THEN NULL ELSE u.avatar_version END AS avatar_version,
            u.privacy_photo AS privacy_photo,
            EXISTS (SELECT 1 FROM contacts k WHERE k.user_id = :me AND k.contact_id = u.id) AS is_contact,
            EXISTS (SELECT 1 FROM contacts k WHERE k.user_id = u.id AND k.contact_id = :me) AS has_me,
            (
                SELECT text
                FROM messages m
                WHERE
                    (m.sender_id = u.id AND m.receiver_id = :me)
                    OR
                    (m.sender_id = :me AND m.receiver_id = u.id)
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT 1
            ) AS last_message,
            (
                SELECT nonce
                FROM messages m
                WHERE
                    (m.sender_id = u.id AND m.receiver_id = :me)
                    OR
                    (m.sender_id = :me AND m.receiver_id = u.id)
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT 1
            ) AS last_nonce,
            (
                SELECT timestamp
                FROM messages m
                WHERE
                    (m.sender_id = u.id AND m.receiver_id = :me)
                    OR
                    (m.sender_id = :me AND m.receiver_id = u.id)
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT 1
            ) AS last_timestamp,
            (
                SELECT sender_id
                FROM messages m
                WHERE
                    (m.sender_id = u.id AND m.receiver_id = :me)
                    OR
                    (m.sender_id = :me AND m.receiver_id = u.id)
                ORDER BY m.timestamp DESC, m.id DESC
                LIMIT 1
            ) AS last_sender_id

        FROM (
            SELECT contact_id AS id FROM contacts WHERE user_id = :me
            UNION
            SELECT receiver_id FROM messages WHERE sender_id = :me
            UNION
            SELECT sender_id FROM messages WHERE receiver_id = :me
        ) AS p
        INNER JOIN users u ON u.id = p.id
        WHERE u.id != :me

        ORDER BY
            last_timestamp DESC,
            username ASC

    """, {"me": g.user_id}).fetchall()

    # who is blocked: either way, the photo of that person is not shown
    i_blocked = {r[0] for r in conn.execute("SELECT blocked_id FROM blocks WHERE blocker_id = ?", (g.user_id,))}
    blocked_me = {r[0] for r in conn.execute("SELECT blocker_id FROM blocks WHERE blocked_id = ?", (g.user_id,))}
    conn.close()

    return jsonify([
        {
            "id": c["id"],
            "username": c["username"],
            "blocked": c["id"] in i_blocked,
            "is_contact": bool(c["is_contact"]),
            # the photo is shown only if the owner lets me see it (see photo_allowed)
            "avatar_version": c["avatar_version"] if (
                photo_allowed(c["privacy_photo"], c["has_me"]) and c["id"] not in i_blocked and c["id"] not in blocked_me
            ) else None,
            "last_message": c["last_message"] or "No messages",
            "last_nonce": c["last_nonce"],
            "last_timestamp": c["last_timestamp"],
            "last_sender_id": c["last_sender_id"]
        }
        for c in contacts
    ]), 200

# Add contacts 
 
@app.route("/api/contacts/add", methods=["POST"])
@token_required
def add_contact():
    username = json_object().get("username")

    if not isinstance(username, str) or not username.strip():
        return api_error("username_required", "Enter username", 400)
    # The name as it was typed or in its normal form (names are kept normalized, but an old account may have an old form)
    typed = username.strip()
    username = normalize_username(username)

    conn = get_db_connection()
    cursor = conn.cursor()

    target_user = cursor.execute(
        "SELECT id, privacy_add FROM users WHERE username IN (?, ?) ORDER BY username = ? DESC LIMIT 1",
        (typed, username, typed)
    ).fetchone()

    if not target_user:
        conn.close()
        return api_error("user_not_found", "User not found", 404)

    contact_id = target_user["id"]

    if contact_id == g.user_id:
        conn.close()
        return api_error("cannot_add_self", "You cant add yourself", 400)

    # A person who does not want to be added (or who blocked you) looks exactly like a person who does not exist.
    if target_user["privacy_add"] == "nobody" or has_blocked(conn, contact_id, g.user_id):
        conn.close()
        return api_error("user_not_found", "User not found", 404)
    if has_blocked(conn, g.user_id, contact_id):
        conn.close()
        return api_error("user_blocked", "You blocked this person. Unblock them first", 403)

    # Only an entry in MY list. The other person is not asked and not told (no event); what a stranger may do is
    # decided by his own privacy settings.
    try:
        cursor.execute(
            "INSERT INTO contacts (user_id, contact_id) VALUES (?, ?)",
            (g.user_id, contact_id)
        )
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        conn.close()
        return api_error("already_contact", "User is already in your contact list", 400)

    conn.close()
    return jsonify({"status": "success", "message": "Contact successfully added"}), 201


# Removes somebody from MY contacts. The conversation stays (it stays in the chat list), the other person is not told,
# and what he may do now is what the settings give to a stranger. Removing somebody who is not there is not an error.
@app.route("/api/contacts/<int:user_id>", methods=["DELETE"])
@token_required
def remove_contact(user_id):
    conn = get_db_connection()
    conn.execute("DELETE FROM contacts WHERE user_id = ? AND contact_id = ?", (g.user_id, user_id))
    conn.commit()
    conn.close()
    return jsonify({"status": "success"}), 200


# Pages

@app.route("/registration", methods=["GET", "POST"])
def registration():
    # Create new account

    data = json_object()
    password = data.get("password")
    email = data.get("email")
    public_key = data.get("public_key")
    username = normalize_username(data.get("username"))

    if not username or not email or not isinstance(password, str) or not password:
        return api_error("registration_fields_required", "Fill in all the fields", 400)

    email = str(email).strip()
    problem = username_problem(username)
    if problem:
        return api_error(problem, RULE_MESSAGES[problem], 400)
    if len(email) > MAX_EMAIL_LENGTH or not EMAIL_PATTERN.match(email):
        return api_error("email_invalid", "Enter a valid e-mail address", 400)
    problem = password_problem(password, username, email)
    if problem:
        return api_error(problem, RULE_MESSAGES[problem], 400)

    hashed_password = generate_password_hash(password)
    # Saving to database

    conn = get_db_connection()
    cursor = conn.cursor()

    # Two names that look like one cannot both exist (it would allow impersonation): "Alice" and "alice", "Иван" and
    # "иван", a Latin name and the same name with a Cyrillic letter, and so on. See account_rules.py.
    key = username_skeleton(username)
    clash = cursor.execute("SELECT username FROM users WHERE username_key = ?", (key,)).fetchone()
    if clash:
        conn.close()
        if clash["username"].casefold() == username.casefold():
            return api_error("user_exists", "User with such name already exist", 400)
        return api_error("username_too_similar", RULE_MESSAGES["username_too_similar"], 400)
    if cursor.execute("SELECT 1 FROM users WHERE lower(email) = lower(?)", (email,)).fetchone():
        conn.close()
        return api_error("email_exists", "User with such email already exist", 400)

    try:
        cursor.execute(
            'INSERT INTO users (username, email, password_hash, public_key, username_key) VALUES (?, ?, ?, ?, ?)',
            (username, email, hashed_password, public_key, key)
        )
        conn.commit()
    except sqlite3.IntegrityError as e:
        # SQLite reports which UNIQUE column failed, e.g. "UNIQUE constraint failed: users.email"
        if "users.email" in str(e):
            return api_error("email_exists", "User with such email already exist", 400)
        return api_error("user_exists", "User with such name already exist", 400)
    finally:
        conn.close()
    return jsonify({"message": "User has been successfully registered"}), 201



@app.route("/login", methods=["POST"])
def login():
    data = json_object()
    username = data.get("username")
    password = data.get("password")

    # checking

    if not isinstance(username, str) or not username.strip() or not isinstance(password, str) or not password:
        return api_error("login_fields_required", "Fill in the fields", 400)

    # The name as it was typed, or in its normal form (names are kept normalized: the same name typed with full-width
    # letters, or with an accent typed in the other way, is the same name). An old account may still have an old form.
    typed = username.strip()
    username = normalize_username(username)

    conn = get_db_connection()
    cursor = conn.cursor()

    user = cursor.execute(
        "SELECT * FROM users WHERE username IN (?, ?) ORDER BY username = ? DESC LIMIT 1", (typed, username, typed)
    ).fetchone()
    conn.close()

    if user is None or not check_password_hash(user['password_hash'], password):
        return api_error("invalid_credentials", "Incorrect login or password", 401)

    token = issue_token(user['id'], user['username'], user['token_version'])

    return jsonify({"status": "success", "token": token, "username": user['username'], "user_id": user['id']}), 200

@app.route("/api/profile", methods=["GET", "POST"])
@token_required
def profile():
    conn = get_db_connection()
    user = conn.execute(
        "SELECT id, username, email, "
        "CASE WHEN avatar IS NULL THEN NULL ELSE avatar_version END AS avatar_version "
        "FROM users WHERE id = ?",
        (g.user_id,)
    ).fetchone()
    conn.close()

    if not user:
        return api_error("user_not_found", "User not found", 404)

    return jsonify({
        "id": user["id"], "username": user["username"], "email": user["email"],
        "avatar_version": user["avatar_version"],   # null = no photo
    }), 200


# Profile photo.
# PUT    /api/profile/avatar          raw image bytes (JPEG, PNG or WebP, up to 256 KB, up to 1024x1024 pixels)
# DELETE /api/profile/avatar          removes the photo
# GET    /api/users/<id>/avatar       the photo of a user; allowed for the user himself and for his contacts
# Every change raises "avatar_version"; clients put it in the URL (?v=) so a new photo is never served from cache.

@app.route("/api/profile/avatar", methods=["PUT"])
@token_required
def set_avatar():
    data = request.get_data()   # up to MAX_CONTENT_LENGTH; the avatar limit is checked below
    if not data:
        return api_error("avatar_invalid", "The image is not valid", 400)
    if len(data) > MAX_AVATAR_BYTES:
        return api_error("avatar_too_large", "The image is too large", 413)

    info = image_info(data)
    if info is None:
        return api_error("avatar_invalid", "The image is not valid", 400)
    mime_type, width, height = info
    if not (1 <= width <= MAX_AVATAR_SIDE and 1 <= height <= MAX_AVATAR_SIDE):
        return api_error("avatar_invalid", "The image is not valid", 400)

    conn = get_db_connection()
    conn.execute(
        "UPDATE users SET avatar = ?, avatar_type = ?, avatar_version = avatar_version + 1 WHERE id = ?",
        (data, mime_type, g.user_id)
    )
    conn.commit()
    version = conn.execute("SELECT avatar_version FROM users WHERE id = ?", (g.user_id,)).fetchone()[0]
    conn.close()
    return jsonify({"avatar_version": version}), 200


@app.route("/api/profile/avatar", methods=["DELETE"])
@token_required
def delete_avatar():
    conn = get_db_connection()
    conn.execute(
        "UPDATE users SET avatar = NULL, avatar_type = NULL, avatar_version = avatar_version + 1 WHERE id = ?",
        (g.user_id,)
    )
    conn.commit()
    conn.close()
    return jsonify({"avatar_version": None}), 200


@app.route("/api/users/<int:user_id>/avatar", methods=["GET"])
@token_required
def get_avatar(user_id):
    conn = get_db_connection()
    allowed = user_id == g.user_id
    if not allowed:
        owner = conn.execute("SELECT privacy_photo FROM users WHERE id = ?", (user_id,)).fetchone()
        # the owner decides: his photo is for the people in HIS contacts
        allowed = (
            owner is not None
            and photo_allowed(owner["privacy_photo"], are_contacts(conn, user_id, g.user_id))
            and not blocked_either_way(conn, g.user_id, user_id)
        )
    row = conn.execute("SELECT avatar, avatar_type FROM users WHERE id = ?", (user_id,)).fetchone() if allowed else None
    conn.close()

    # "No such user", "no photo" and "not allowed" look the same on purpose: ids cannot be probed.
    if row is None or row["avatar"] is None:
        return api_error("avatar_not_found", "No photo", 404)

    response = app.response_class(bytes(row["avatar"]), mimetype=row["avatar_type"])
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    response.headers["Cache-Control"] = "private, max-age=3600"   # safe: the URL changes with the version
    return response


def add_event(conn, user_id, event_type, data):
    """Puts an event in the queue of a user. The caller commits."""
    conn.execute(
        "INSERT INTO events (user_id, type, data) VALUES (?, ?, ?)",
        (user_id, event_type, json.dumps(data))
    )


def cleanup_events(ttl_minutes=EVENT_TTL_MINUTES):
    """Deletes old events. Returns how many were deleted."""
    conn = get_db_connection()
    deleted = conn.execute(
        "DELETE FROM events WHERE created_at < datetime('now', ?)", (f"-{int(ttl_minutes)} minutes",)
    ).rowcount
    conn.execute("DELETE FROM call_sessions WHERE updated_at < datetime('now', ?)", (f"-{CALL_SESSION_HOURS} hours",))
    conn.commit()
    conn.close()
    return deleted


def cleanup_events_if_due():
    global _last_event_cleanup
    if time.time() - _last_event_cleanup >= EVENT_CLEANUP_INTERVAL_SECONDS:
        _last_event_cleanup = time.time()
        cleanup_events()


# Events for the logged-in user.
#   GET /api/events?after=-1                the first call of a client: answers at once with the current cursor
#   GET /api/events?after=<cursor>&wait=25  the events newer than the cursor; waits up to `wait` seconds for the first one
# Answer: {"events": [{"id", "type", "data", "age"}], "cursor": <id of the last event>, "reset": <true if the cursor was
# from before the database was recreated>, "superseded": <true if a newer waiting request of the same person ended this
# one, see MAX_POLLS_PER_USER>}. The client keeps the cursor and sends it with the next call.
@app.route("/api/events", methods=["GET"])
@token_required
def get_events():
    cleanup_events_if_due()

    after = request.args.get("after", default=-1, type=int)
    wait = min(max(request.args.get("wait", default=0, type=float), 0.0), MAX_EVENT_WAIT_SECONDS)

    conn = get_db_connection()
    latest = conn.execute("SELECT COALESCE(MAX(id), 0) FROM events").fetchone()[0]

    # First call: start from "now" (what happened before is not news). A cursor from the future means that the
    # database was recreated: start from "now" as well and say so.
    if after < 0 or after > latest:
        conn.close()
        return jsonify({"events": [], "cursor": latest, "reset": after > latest})

    # A request that waits takes a place among the waiting requests of this person (see MAX_POLLS_PER_USER); a request
    # that does not wait (wait=0) is over at once and is not counted.
    poll = {"superseded": False}
    if wait > 0:
        with _polls_lock:
            waiting = _polls.setdefault(g.user_id, [])
            waiting.append(poll)
            while len(waiting) > MAX_POLLS_PER_USER:
                waiting.pop(0)["superseded"] = True

    try:
        deadline = time.monotonic() + wait
        while True:
            rows = conn.execute(
                "SELECT id, type, data, CAST(strftime('%s','now') AS INTEGER) - CAST(strftime('%s', created_at) AS INTEGER) AS age "
                "FROM events WHERE user_id = ? AND id > ? ORDER BY id LIMIT 100",
                (g.user_id, after)
            ).fetchall()
            if rows or poll["superseded"] or time.monotonic() >= deadline:
                break
            time.sleep(EVENT_CHECK_INTERVAL_SECONDS)
    finally:
        # whatever happens, the place is given back and the connection closed (a leak here would end in a refusal)
        conn.close()
        if wait > 0:
            with _polls_lock:
                waiting = _polls.get(g.user_id, [])
                if poll in waiting:
                    waiting.remove(poll)
                if not waiting:
                    _polls.pop(g.user_id, None)

    # "age": how many seconds ago the event happened, by the clock of the SERVER. A phone that was off for a minute gets
    # an old "someone is calling" event when it connects: the client must not ring for it, and it cannot compare
    # clocks of two different devices, so the server tells the age.
    events = [{"id": r["id"], "type": r["type"], "data": json.loads(r["data"]), "age": max(0, r["age"])} for r in rows]
    # "superseded": a newer request of this person took the place of this one (another tab, or a reload). The client waits
    # a few seconds before it asks again, so that two tabs do not take turns in ending each other's request at once.
    return jsonify({
        "events": events, "cursor": events[-1]["id"] if events else after, "reset": False,
        "superseded": poll["superseded"],
    })


def are_contacts(conn, user_a, user_b):
    """True if user_a has user_b in HIS contacts. The order matters: contacts are not mutual."""
    return conn.execute(
        "SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?", (user_a, user_b)
    ).fetchone() is not None


def photo_allowed(privacy_photo, owner_has_viewer):
    """The photo setting of the OWNER: "contacts" = the people he has in his contacts, "nobody" = nobody."""
    return privacy_photo == "contacts" and bool(owner_has_viewer)


def may_call(conn, caller_id, callee_id):
    """May caller_id start a call to callee_id? The settings of the person who is called decide (blocks are checked
    separately). "contacts" = the callee has the caller in HIS contacts."""
    callee = conn.execute("SELECT privacy_call FROM users WHERE id = ?", (callee_id,)).fetchone()
    if callee is None or callee["privacy_call"] == "nobody":
        return False
    return callee["privacy_call"] == "everyone" or are_contacts(conn, callee_id, caller_id)


def call_session_active(conn, user_a, user_b):
    """Was a call between these two people allowed to start, and has there been a signal in the last hours?"""
    low, high = sorted((user_a, user_b))
    return conn.execute(
        "SELECT 1 FROM call_sessions WHERE user_a = ? AND user_b = ? AND updated_at >= datetime('now', ?)",
        (low, high, f"-{CALL_SESSION_HOURS} hours")
    ).fetchone() is not None


def touch_call_session(conn, user_a, user_b):
    """Starts or renews the call between two people. The caller commits."""
    low, high = sorted((user_a, user_b))
    conn.execute(
        "INSERT INTO call_sessions (user_a, user_b, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) "
        "ON CONFLICT(user_a, user_b) DO UPDATE SET updated_at = CURRENT_TIMESTAMP",
        (low, high)
    )


# One signal of a call, for another person. Only between contacts, so a stranger cannot make a phone ring.
# Body: {"to": <user id>, "payload": <encrypted text>, "nonce": <nonce>}; the payload is what the browsers say to each
# other, the server sees only that somebody sent something to somebody.
@app.route("/api/calls/signal", methods=["POST"])
@token_required
def call_signal():
    data = request.get_json(silent=True) or {}
    payload, nonce = data.get("payload"), data.get("nonce")
    try:
        recipient = int(data.get("to"))
    except (TypeError, ValueError):
        return api_error("user_not_found", "User not found", 404)
    if (not isinstance(payload, str) or not isinstance(nonce, str) or not payload or not nonce
            or len(payload) > MAX_CALL_SIGNAL_CHARS or len(nonce) > 64):
        return api_error("message_fields_required", "Recipient, text and nonce mandatory", 400)

    # a limit per person and minute: a flood of signals would fill the queue of the other person
    now = time.time()
    recent = [t for t in _call_signal_times.get(g.user_id, []) if now - t < 60]
    if len(recent) >= CALL_SIGNALS_PER_MINUTE:
        _call_signal_times[g.user_id] = recent
        return api_error("too_many_requests", "Too many requests, try again in a minute", 429)
    recent.append(now)
    _call_signal_times[g.user_id] = recent

    conn = get_db_connection()
    # "no such user", "blocked", "not allowed" and "does not take calls" all look the same: the answer must not tell
    refused = recipient == g.user_id or blocked_either_way(conn, g.user_id, recipient)
    if not refused:
        if data.get("offer") is True:
            # The signals are encrypted, so the server cannot tell the first one ("calling you") from the others; the
            # browser says it. The first one is checked against the settings of the person who is called.
            refused = not may_call(conn, g.user_id, recipient)
        else:
            # Everything else is passed on only inside a call that was allowed to start. A browser that says "this is
            # not the first signal" about a first one therefore rings nobody.
            refused = not call_session_active(conn, g.user_id, recipient)
    if refused:
        conn.close()
        return api_error("user_not_found", "User not found", 404)
    touch_call_session(conn, g.user_id, recipient)
    sender = conn.execute(
        "SELECT username, avatar IS NOT NULL AS has_avatar, avatar_version, privacy_photo FROM users WHERE id = ?",
        (g.user_id,)
    ).fetchone()
    # the caller's photo is shown to the person who is called only if the caller lets him see it
    sender_photo = (
        sender["avatar_version"]
        if sender and sender["has_avatar"] and photo_allowed(sender["privacy_photo"], are_contacts(conn, g.user_id, recipient))
        else None
    )
    add_event(conn, recipient, "call", {
        "from": g.user_id,
        "from_username": sender["username"] if sender else "",
        "avatar_version": sender_photo,
        "payload": payload,
        "nonce": nonce,
    })
    conn.commit()
    conn.close()
    return jsonify({"ok": True}), 200


def configured_ice_servers():
    """The STUN/TURN servers that the browsers use to find a way to each other, from key.env:

      ICE_SERVERS   a JSON list, for example [{"urls": "stun:stun.example.org:3478"}] (STUN, or TURN with a fixed login)
      TURN_URLS     comma-separated addresses of a TURN server (coturn) that uses "static-auth-secret"
      TURN_SECRET   that secret: every person gets a login that works for a few hours (see below)

    Nothing is configured by default: calls then work inside one network, and no third party learns anything.
    """
    servers = []
    raw = os.getenv("ICE_SERVERS", "").strip()
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                servers.extend(s for s in parsed if isinstance(s, dict) and s.get("urls"))
        except ValueError:
            print("ICE_SERVERS in key.env is not valid JSON: ignored")
    return servers


def turn_server_for(user_id):
    """A TURN server entry with a login for this person that expires (coturn "use-auth-secret": the user name is the
    expiry time, the password is its HMAC-SHA1 with the shared secret). Returns None when no TURN is configured."""
    urls = [u.strip() for u in os.getenv("TURN_URLS", "").split(",") if u.strip()]
    secret = os.getenv("TURN_SECRET", "")
    if not urls or not secret:
        return None
    username = f"{int(time.time()) + TURN_CREDENTIAL_TTL_SECONDS}:{user_id}"
    credential = base64.b64encode(hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
    return {"urls": urls, "username": username, "credential": credential}


# The servers a browser should use for a call, and whether a relay (TURN) exists at all: without one the person
# cannot ask for "relay only" (hide my address from the other side).
@app.route("/api/ice-servers", methods=["GET"])
@token_required
def ice_servers():
    servers = configured_ice_servers()
    turn = turn_server_for(g.user_id)
    if turn:
        servers.append(turn)
    def is_relay(url):
        return str(url).startswith(("turn:", "turns:"))
    has_relay = any(is_relay(u) for s in servers for u in (s["urls"] if isinstance(s["urls"], list) else [s["urls"]]))
    return jsonify({"iceServers": servers, "relayAvailable": has_relay})


def has_blocked(conn, blocker, blocked):
    return conn.execute(
        "SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?", (blocker, blocked)
    ).fetchone() is not None


def blocked_either_way(conn, user_a, user_b):
    return has_blocked(conn, user_a, user_b) or has_blocked(conn, user_b, user_a)


def message_refusal(conn, sender_id, receiver_id):
    """None if the sender may write to the receiver; otherwise the answer to send back. Does not tell WHY the receiver
    refuses (blocked, or he only takes messages from contacts): the sender must not be able to find that out."""
    receiver = conn.execute("SELECT privacy_message FROM users WHERE id = ?", (receiver_id,)).fetchone()
    if receiver is None:
        return api_error("user_not_found", "User not found", 404)
    if has_blocked(conn, sender_id, receiver_id):
        return api_error("user_blocked", "You blocked this person. Unblock them first", 403)
    if has_blocked(conn, receiver_id, sender_id) or (
        receiver["privacy_message"] == "contacts" and not are_contacts(conn, receiver_id, sender_id)
    ):
        return api_error("message_not_allowed", "This person does not accept messages from you", 403)
    return None


def privacy_answer(conn, user_id):
    row = conn.execute(
        "SELECT privacy_message, privacy_add, privacy_call, privacy_photo, privacy_group FROM users WHERE id = ?", (user_id,)
    ).fetchone()
    blocked = conn.execute(
        "SELECT u.id, u.username FROM blocks b JOIN users u ON u.id = b.blocked_id "
        "WHERE b.blocker_id = ? ORDER BY b.created_at, u.id", (user_id,)
    ).fetchall()
    return {
        "message": row["privacy_message"], "add": row["privacy_add"],
        "call": row["privacy_call"], "photo": row["privacy_photo"], "group": row["privacy_group"],
        "blocked": [{"id": b["id"], "username": b["username"]} for b in blocked],
    }


# Privacy settings. GET gives them with the list of blocked people; PUT changes the ones that are sent.
@app.route("/api/privacy", methods=["GET"])
@token_required
def get_privacy():
    conn = get_db_connection()
    answer = privacy_answer(conn, g.user_id)
    conn.close()
    return jsonify(answer), 200


@app.route("/api/privacy", methods=["PUT"])
@token_required
def set_privacy():
    data = request.get_json(silent=True) or {}
    changes = {}
    for key, allowed in PRIVACY_OPTIONS.items():
        if key in data:
            if data[key] not in allowed:
                return api_error("privacy_invalid", "Wrong privacy setting", 400)
            changes[f"privacy_{key}"] = data[key]
    conn = get_db_connection()
    if changes:
        conn.execute(
            f"UPDATE users SET {', '.join(f'{column} = ?' for column in changes)} WHERE id = ?",
            (*changes.values(), g.user_id)
        )
        conn.commit()
    answer = privacy_answer(conn, g.user_id)
    conn.close()
    return jsonify(answer), 200


@app.route("/api/blocks", methods=["POST"])
@token_required
def block_user():
    data = request.get_json(silent=True) or {}
    try:
        target = int(data.get("user_id"))
    except (TypeError, ValueError):
        return api_error("user_not_found", "User not found", 404)
    if target == g.user_id:
        return api_error("cannot_block_self", "You cannot block yourself", 400)
    conn = get_db_connection()
    if conn.execute("SELECT 1 FROM users WHERE id = ?", (target,)).fetchone() is None:
        conn.close()
        return api_error("user_not_found", "User not found", 404)
    conn.execute("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)", (g.user_id, target))
    conn.commit()
    answer = privacy_answer(conn, g.user_id)
    conn.close()
    return jsonify(answer), 200


@app.route("/api/blocks/<int:user_id>", methods=["DELETE"])
@token_required
def unblock_user(user_id):
    conn = get_db_connection()
    conn.execute("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?", (g.user_id, user_id))
    conn.commit()
    answer = privacy_answer(conn, g.user_id)
    conn.close()
    return jsonify(answer), 200


# Change of the user name and the e-mail address. The current password is always needed (a stolen session must not be
# able to take the account over). Nothing is sent to the address: there is no mail server, so it is not verified.
# PUT /api/profile  { "current_password", "username"?, "email"? }
@app.route("/api/profile", methods=["PUT"])
@token_required
def update_profile():
    data = request.get_json(silent=True) or {}

    now = time.time()
    recent = [t for t in _profile_check_times.get(g.user_id, []) if now - t < 60]
    if len(recent) >= PROFILE_CHECKS_PER_MINUTE:
        _profile_check_times[g.user_id] = recent
        return api_error("too_many_requests", "Too many requests, try again in a minute", 429)
    recent.append(now)
    _profile_check_times[g.user_id] = recent

    conn = get_db_connection()
    user = conn.execute("SELECT id, username, email, password_hash FROM users WHERE id = ?", (g.user_id,)).fetchone()
    if user is None:
        conn.close()
        return api_error("user_not_found", "User not found", 404)
    password = data.get("current_password")
    if not isinstance(password, str) or not password or not check_password_hash(user["password_hash"], password):
        conn.close()
        return api_error("wrong_current_password", "Current password is incorrect", 400)

    username, email = user["username"], user["email"]
    new_key = None      # the skeleton of the new name, if the name changes (see account_rules.py)
    if data.get("username") is not None:
        wanted = normalize_username(data["username"])
        if wanted != username:
            problem = username_problem(wanted)
            if problem:
                conn.close()
                return api_error(problem, RULE_MESSAGES[problem], 400)
            new_key = username_skeleton(wanted)
            clash = conn.execute("SELECT username FROM users WHERE username_key = ? AND id != ?", (new_key, g.user_id)).fetchone()
            if clash:
                conn.close()
                if clash["username"].casefold() == wanted.casefold():
                    return api_error("user_exists", "User with such name already exist", 400)
                return api_error("username_too_similar", RULE_MESSAGES["username_too_similar"], 400)
            username = wanted
    if data.get("email") is not None:
        wanted = str(data["email"]).strip()
        if wanted != email:
            if len(wanted) > MAX_EMAIL_LENGTH or not EMAIL_PATTERN.match(wanted):
                conn.close()
                return api_error("email_invalid", "Enter a valid e-mail address", 400)
            if conn.execute("SELECT 1 FROM users WHERE lower(email) = lower(?) AND id != ?", (wanted, g.user_id)).fetchone():
                conn.close()
                return api_error("email_exists", "User with such email already exist", 400)
            email = wanted

    try:
        conn.execute(
            "UPDATE users SET username = ?, email = ?, username_key = COALESCE(?, username_key) WHERE id = ?",
            (username, email, new_key, g.user_id)
        )
        conn.commit()
    except sqlite3.IntegrityError as e:       # somebody took the name at the same moment
        conn.rollback()
        conn.close()
        return api_error("email_exists" if "users.email" in str(e) else "user_exists", "Already taken", 400)
    conn.close()
    return jsonify({"username": username, "email": email}), 200


# Change password

@app.route("/api/change-password", methods=["POST"])
@token_required
def change_password():
    data = request.json or {}
    old_password = data.get("old_password")
    new_password = data.get("new_password")
    confirmation = data.get("confirmation")

    # Checking correctness of the input
    if (not isinstance(old_password, str) or not isinstance(new_password, str) or not isinstance(confirmation, str)
            or not old_password or not new_password or not confirmation):
        return api_error("password_fields_required", "All fields are required", 400)
    if old_password == new_password:
        return api_error("password_same_as_old", "New password must be different from the old one", 400)
    if new_password != confirmation:
        return api_error("password_mismatch", "Passwords do not match", 400)

    conn = get_db_connection()
    user = conn.execute("SELECT username, email, password_hash FROM users WHERE id = ?", (g.user_id,)).fetchone()

    if user is None:
        conn.close()
        return api_error("user_not_found", "User not found", 404)

    # Checking the old password. 400 and not 401 on purpose: the session itself is valid,
    # the client must not treat this as "log in again".
    if not check_password_hash(user["password_hash"], old_password):
        conn.close()
        return api_error("wrong_current_password", "Current password is incorrect", 400)

    # The new password has to be a good one (after the old password is checked: the answer tells nothing to somebody
    # who does not know it)
    problem = password_problem(new_password, user["username"], user["email"])
    if problem:
        conn.close()
        return api_error(problem, RULE_MESSAGES[problem], 400)

    # Raising token_version cancels every token of this account (also on other devices)
    conn.execute(
        "UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?",
        (generate_password_hash(new_password), g.user_id)
    )
    conn.commit()
    row = conn.execute("SELECT username, token_version FROM users WHERE id = ?", (g.user_id,)).fetchone()
    conn.close()

    # The token the request came with is cancelled too, so this device gets a new one and stays logged in
    return jsonify({
        "status": "success",
        "message": "Password successfully changed",
        "token": issue_token(g.user_id, row["username"], row["token_version"]),
    }), 200


# Logout: cancels every token of the account (the browser also forgets its own)
@app.route("/api/logout", methods=["POST"])
@token_required
def logout():
    conn = get_db_connection()
    conn.execute("UPDATE users SET token_version = token_version + 1 WHERE id = ?", (g.user_id,))
    conn.commit()
    conn.close()
    return jsonify({"status": "success"}), 200


# Too big request body (see MAX_CONTENT_LENGTH)
@app.errorhandler(413)
def request_too_large(_error):
    return api_error("file_too_large", "The file is too large", 413)


# Upload of an encrypted attachment.
# The body is the raw ciphertext (Content-Type: application/octet-stream), the recipient is in the query:
# POST /api/attachments?recipient_id=<id>. Only the uploader and the recipient can download it later.
# POST /api/attachments?group_id=<id> (a member of the group): the file of a group message; every member can download it.
@app.route("/api/attachments", methods=["POST"])
@token_required
def upload_attachment():
    cleanup_orphans_if_due()

    recipient_id = request.args.get("recipient_id", type=int)
    group_id = request.args.get("group_id", type=int)
    if bool(recipient_id) == bool(group_id):        # exactly one of them
        return api_error("recipient_required", "Recipient is required", 400)

    conn = get_db_connection()
    if group_id:
        if group_role(conn, group_id, g.user_id) is None:
            conn.close()
            return api_error("group_not_found", "Group not found", 404)
        recipient_id = g.user_id        # the column cannot be empty; for a group file the recipient does not matter
    else:
        refusal = message_refusal(conn, g.user_id, recipient_id)
        if refusal:
            conn.close()
            return refusal

    data = request.get_data()   # raises 413 (handled above) if the body exceeds MAX_CONTENT_LENGTH
    if not data:
        conn.close()
        return api_error("empty_file", "The file is empty", 400)

    attachment_id = secrets.token_urlsafe(16)   # 22 random URL-safe characters, cannot be guessed
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    with open(os.path.join(UPLOAD_DIR, attachment_id), "wb") as f:
        f.write(data)

    conn.execute(
        "INSERT INTO attachments (id, uploader_id, recipient_id, group_id, size, claimed) VALUES (?, ?, ?, ?, ?, 0)",
        (attachment_id, g.user_id, recipient_id, group_id, len(data))
    )
    conn.commit()
    conn.close()

    return jsonify({"id": attachment_id, "size": len(data)}), 201


# Deletes an upload that has not become part of a message (the client calls it when sending failed).
# Only the uploader can do it, and only while the file is unclaimed: a file that belongs to a sent message
# is never deleted here, even if the client thinks the send failed (for example, the answer got lost).
@app.route("/api/attachments/<attachment_id>", methods=["DELETE"])
@token_required
def delete_attachment(attachment_id):
    if not ATTACHMENT_ID_PATTERN.match(attachment_id):
        return api_error("attachment_not_found", "Attachment not found", 404)

    conn = get_db_connection()
    deleted = conn.execute(
        "DELETE FROM attachments WHERE id = ? AND uploader_id = ? AND claimed = 0",
        (attachment_id, g.user_id)
    ).rowcount
    conn.commit()
    conn.close()

    if deleted != 1:
        return api_error("attachment_not_found", "Attachment not found", 404)
    remove_upload_file(attachment_id)
    return jsonify({"deleted": True}), 200


def remove_upload_file(attachment_id):
    try:
        os.remove(os.path.join(UPLOAD_DIR, attachment_id))
    except FileNotFoundError:
        pass


def cleanup_orphan_attachments(ttl_minutes=ORPHAN_ATTACHMENT_TTL_MINUTES):
    """Deletes uploads that never became part of a message, and files that have no record at all.

    Returns the number of removed files. Files that belong to a sent message (claimed = 1) are never touched.
    """
    conn = get_db_connection()
    old_unclaimed = conn.execute(
        "SELECT id FROM attachments WHERE claimed = 0 AND created_at < datetime('now', ?)",
        (f"-{int(ttl_minutes)} minutes",)
    ).fetchall()
    for row in old_unclaimed:
        conn.execute("DELETE FROM attachments WHERE id = ? AND claimed = 0", (row["id"],))
        remove_upload_file(row["id"])
    conn.commit()
    removed = len(old_unclaimed)

    # A file on disk without any record (the server stopped between writing the file and recording it).
    if os.path.isdir(UPLOAD_DIR):
        known = {row["id"] for row in conn.execute("SELECT id FROM attachments")}
        cutoff = time.time() - int(ttl_minutes) * 60
        for name in os.listdir(UPLOAD_DIR):
            path = os.path.join(UPLOAD_DIR, name)
            if (name not in known and ATTACHMENT_ID_PATTERN.match(name)
                    and os.path.isfile(path) and os.path.getmtime(path) < cutoff):
                os.remove(path)
                removed += 1
    conn.close()
    return removed


def cleanup_orphans_if_due():
    # Called on uploads, so a busy server cleans up by itself without a scheduler; at most every 10 minutes.
    global _last_orphan_cleanup
    if time.time() - _last_orphan_cleanup >= ORPHAN_CLEANUP_INTERVAL_SECONDS:
        _last_orphan_cleanup = time.time()
        cleanup_orphan_attachments()


# Download of an encrypted attachment (only for its uploader and its recipient; a file of a group: for its members).
# Someone else gets the same 404 as for an id that does not exist, so ids cannot be probed.
@app.route("/api/attachments/<attachment_id>", methods=["GET"])
@token_required
def download_attachment(attachment_id):
    if not ATTACHMENT_ID_PATTERN.match(attachment_id):
        return api_error("attachment_not_found", "Attachment not found", 404)

    conn = get_db_connection()
    row = conn.execute(
        "SELECT uploader_id, recipient_id, group_id FROM attachments WHERE id = ?", (attachment_id,)
    ).fetchone()
    if row is None:
        allowed = False
    elif row["group_id"] is None:
        allowed = g.user_id in (row["uploader_id"], row["recipient_id"])
    else:
        allowed = group_role(conn, row["group_id"], g.user_id) is not None      # a member of the group, today
    conn.close()

    if not allowed:
        return api_error("attachment_not_found", "Attachment not found", 404)

    path = os.path.join(UPLOAD_DIR, attachment_id)   # safe: the id matched the pattern and exists in the DB
    if not os.path.isfile(path):
        return api_error("attachment_not_found", "Attachment not found", 404)

    response = send_file(
        path, mimetype="application/octet-stream",
        as_attachment=True, download_name="attachment.bin", max_age=0
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "private, no-store"
    return response


# Endpoint with public key

@app.route("/api/user-key/<int:user_id>", methods=["GET"])
@token_required
def get_user_key(user_id):
    conn = get_db_connection()
    user = conn.execute("SELECT public_key FROM users WHERE id = ?", (user_id,)).fetchone()
    conn.close()
    if not user or not user["public_key"]:
        return api_error("key_not_found", "Key not found", 404)
    return jsonify({"public_key": user["public_key"]}), 200




# ---------------------------------------------------------------------------------------------------------------------
# Groups.
#
# Every member gets his OWN copy of every message, encrypted in the browser of the sender with crypto_box (sender -> that
# member), exactly like a personal message. So the group has no key of its own: nothing has to be changed when somebody
# joins or leaves, and nobody can write in the name of another member (a copy opens only with the keys of its real
# sender). The sender also sends a copy to himself: that is how he reads his own messages again.
#   chat_groups, chat_group_members   who is in which group; role "admin" or "member". At first the creator is the only
#                                     admin; when the last admin leaves, the member who joined first becomes one.
#   group_messages                    one row per message
#   group_message_copies              one row per message and member: the ciphertext for that member
# A member sees only the copies made for him: whoever joins later sees only what is sent after that, and whoever
# leaves (or is removed) loses his copies. The server sees who writes to which group and when, like in personal chats,
# and the NAME of the group (it is not encrypted).
MAX_GROUP_MEMBERS = 30
MAX_GROUP_NAME_LENGTH = 64
MAX_GROUP_COPY_CHARS = 256 * 1024       # one copy: the text and the records of up to 5 files with their previews
MAX_NONCE_CHARS = 64
GROUP_MESSAGES_PER_MINUTE = 60
GROUP_CHANGES_PER_MINUTE = 20           # creating, renaming, adding, removing
_group_message_times = {}
_group_change_times = {}


def json_object():
    """The JSON body of the request if it is an object, otherwise an empty one (a list or a number is not a body)."""
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def as_user_id(value):
    """An id from the request as a whole number, or None. A bool, a fraction or a text that is not a number is no id."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.isascii() and value.isdigit() and len(value) < 12:
        return int(value)
    return None


def id_list(value):
    """A list of different ids from the request (at most MAX_GROUP_MEMBERS of them), or None if it is not one."""
    if not isinstance(value, list) or len(value) > MAX_GROUP_MEMBERS:
        return None
    ids = []
    for item in value:
        user_id = as_user_id(item)
        if user_id is None:
            return None
        if user_id not in ids:
            ids.append(user_id)
    return ids


def group_name(value):
    """The name of a group without the spaces around it, or None if it is not a name."""
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not 1 <= len(name) <= MAX_GROUP_NAME_LENGTH or any(unicodedata.category(ch).startswith("C") for ch in name):
        return None
    return name


def too_many_requests(times, user_id, limit, window=60.0):
    """True if the user has already made `limit` requests in the last `window` seconds; otherwise counts this one."""
    now = time.monotonic()
    recent = [t for t in times.get(user_id, []) if now - t < window]
    if len(recent) >= limit:
        times[user_id] = recent
        return True
    recent.append(now)
    times[user_id] = recent
    return False


def too_many_answer():
    return api_error("too_many_requests", "Too many requests, try again in a minute", 429)


def group_member_ids(conn, group_id):
    return {r[0] for r in conn.execute("SELECT user_id FROM chat_group_members WHERE group_id = ?", (group_id,))}


def group_role(conn, group_id, user_id):
    row = conn.execute(
        "SELECT role FROM chat_group_members WHERE group_id = ? AND user_id = ?", (group_id, user_id)
    ).fetchone()
    return row["role"] if row else None


def may_add_to_group(conn, adder_id, target_id):
    """May adder_id put target_id into a group? The settings of the person who is added decide: "contacts" = he has the
    adder in HIS contacts. A refusal and "no such user" look the same to the adder."""
    target = conn.execute("SELECT privacy_group FROM users WHERE id = ?", (target_id,)).fetchone()
    if target is None or target["privacy_group"] == "nobody" or blocked_either_way(conn, adder_id, target_id):
        return False
    return target["privacy_group"] == "everyone" or are_contacts(conn, target_id, adder_id)


def people_to_add(conn, group_id, adder_id, ids):
    """(the people who can be added, the number of refusals). People who are in the group already count as neither."""
    current = group_member_ids(conn, group_id) if group_id else set()
    allowed, refused = [], 0
    for user_id in ids:
        if user_id in current:
            continue
        if may_add_to_group(conn, adder_id, user_id):
            allowed.append(user_id)
        else:
            refused += 1
    return allowed, refused


def group_details(conn, group_id, me):
    """The group as the member `me` sees it, with the members and their public keys (a sender needs them to encrypt)."""
    group = conn.execute("SELECT id, name, creator_id FROM chat_groups WHERE id = ?", (group_id,)).fetchone()
    rows = conn.execute("""
        SELECT u.id, u.username, u.public_key, u.privacy_photo, m.role,
               CASE WHEN u.avatar IS NULL THEN NULL ELSE u.avatar_version END AS avatar_version
        FROM chat_group_members m
        JOIN users u ON u.id = m.user_id
        WHERE m.group_id = ?
        ORDER BY (m.role = 'admin') DESC, m.joined_at, u.id
    """, (group_id,)).fetchall()
    owners_with_me = {r[0] for r in conn.execute("SELECT user_id FROM contacts WHERE contact_id = ?", (me,))}
    i_blocked = {r[0] for r in conn.execute("SELECT blocked_id FROM blocks WHERE blocker_id = ?", (me,))}
    blocked_me = {r[0] for r in conn.execute("SELECT blocker_id FROM blocks WHERE blocked_id = ?", (me,))}
    members = []
    for r in rows:
        photo_shown = r["id"] == me or (
            photo_allowed(r["privacy_photo"], r["id"] in owners_with_me)
            and r["id"] not in i_blocked and r["id"] not in blocked_me
        )
        members.append({
            "id": r["id"], "username": r["username"], "role": r["role"], "public_key": r["public_key"],
            "avatar_version": r["avatar_version"] if photo_shown else None,
        })
    return {
        "id": group["id"], "name": group["name"], "creator_id": group["creator_id"],
        "my_role": next((m["role"] for m in members if m["id"] == me), None),
        "member_count": len(members), "members": members,
    }


def tell_group(conn, user_ids, event_type, group_id):
    """An event about a group for each of the people; the data holds only the id of the group."""
    for user_id in user_ids:
        add_event(conn, user_id, event_type, {"group_id": group_id})


# Creates a group. Body: {"name": "...", "members": [user ids]}. The people whose settings do not allow it are left out
# without a word about who and why; "not_added" is only how many. A group needs at least one other person.
@app.route("/api/groups", methods=["POST"])
@token_required
def create_group():
    if too_many_requests(_group_change_times, g.user_id, GROUP_CHANGES_PER_MINUTE):
        return too_many_answer()
    data = json_object()
    name = group_name(data.get("name"))
    if name is None:
        return api_error("group_name_invalid", "The name of the group is not valid", 400)
    ids = id_list(data.get("members"))
    if ids is None:
        return api_error("group_members_invalid", "The list of members is not valid", 400)
    ids = [i for i in ids if i != g.user_id]

    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        allowed, refused = people_to_add(conn, None, g.user_id, ids)
        if not allowed:
            return api_error("group_members_required", "Nobody could be added to the group", 400)
        if 1 + len(allowed) > MAX_GROUP_MEMBERS:
            return api_error("group_full", f"A group has at most {MAX_GROUP_MEMBERS} members", 400)
        group_id = conn.execute(
            "INSERT INTO chat_groups (name, creator_id) VALUES (?, ?)", (name, g.user_id)
        ).lastrowid
        conn.execute(
            "INSERT INTO chat_group_members (group_id, user_id, role) VALUES (?, ?, 'admin')", (group_id, g.user_id)
        )
        conn.executemany(
            "INSERT INTO chat_group_members (group_id, user_id, role) VALUES (?, ?, 'member')",
            [(group_id, user_id) for user_id in allowed]
        )
        tell_group(conn, allowed, "group-changed", group_id)
        conn.commit()
        answer = group_details(conn, group_id, g.user_id)
    finally:
        conn.close()
    answer["not_added"] = refused
    return jsonify(answer), 201


# The groups of the user, newest activity first. The last message is the copy made for him (the client decrypts it).
@app.route("/api/groups", methods=["GET"])
@token_required
def list_groups():
    conn = get_db_connection()
    rows = conn.execute("""
        SELECT
            gr.id, gr.name, gr.created_at, me.role AS my_role,
            (SELECT COUNT(*) FROM chat_group_members x WHERE x.group_id = gr.id) AS member_count,
            (
                SELECT c.text FROM group_messages m
                JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = :me
                WHERE m.group_id = gr.id ORDER BY m.timestamp DESC, m.id DESC LIMIT 1
            ) AS last_message,
            (
                SELECT c.nonce FROM group_messages m
                JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = :me
                WHERE m.group_id = gr.id ORDER BY m.timestamp DESC, m.id DESC LIMIT 1
            ) AS last_nonce,
            (
                SELECT m.timestamp FROM group_messages m
                JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = :me
                WHERE m.group_id = gr.id ORDER BY m.timestamp DESC, m.id DESC LIMIT 1
            ) AS last_timestamp,
            (
                SELECT m.sender_id FROM group_messages m
                JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = :me
                WHERE m.group_id = gr.id ORDER BY m.timestamp DESC, m.id DESC LIMIT 1
            ) AS last_sender_id,
            (
                SELECT u.username FROM group_messages m
                JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = :me
                JOIN users u ON u.id = m.sender_id
                WHERE m.group_id = gr.id ORDER BY m.timestamp DESC, m.id DESC LIMIT 1
            ) AS last_sender_username
        FROM chat_group_members me
        JOIN chat_groups gr ON gr.id = me.group_id
        WHERE me.user_id = :me
        ORDER BY COALESCE(last_timestamp, gr.created_at) DESC, gr.id DESC
    """, {"me": g.user_id}).fetchall()
    conn.close()
    return jsonify([
        {
            "id": r["id"], "name": r["name"], "created_at": r["created_at"], "my_role": r["my_role"],
            "member_count": r["member_count"],
            "last_message": r["last_message"], "last_nonce": r["last_nonce"],
            "last_timestamp": r["last_timestamp"], "last_sender_id": r["last_sender_id"],
            "last_sender_username": r["last_sender_username"],
        }
        for r in rows
    ]), 200


# One group with its members. Only a member may ask (anybody else gets "no such group").
@app.route("/api/groups/<int:group_id>", methods=["GET"])
@token_required
def get_group(group_id):
    conn = get_db_connection()
    if group_role(conn, group_id, g.user_id) is None:
        conn.close()
        return api_error("group_not_found", "Group not found", 404)
    answer = group_details(conn, group_id, g.user_id)
    conn.close()
    return jsonify(answer), 200


# Renames a group. Admins only. Body: {"name": "..."}
@app.route("/api/groups/<int:group_id>", methods=["PUT"])
@token_required
def rename_group(group_id):
    if too_many_requests(_group_change_times, g.user_id, GROUP_CHANGES_PER_MINUTE):
        return too_many_answer()
    name = group_name(json_object().get("name"))
    if name is None:
        return api_error("group_name_invalid", "The name of the group is not valid", 400)
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        role = group_role(conn, group_id, g.user_id)
        if role is None:
            return api_error("group_not_found", "Group not found", 404)
        if role != "admin":
            return api_error("not_group_admin", "Only an admin can do that", 403)
        conn.execute("UPDATE chat_groups SET name = ? WHERE id = ?", (name, group_id))
        tell_group(conn, group_member_ids(conn, group_id) - {g.user_id}, "group-changed", group_id)
        conn.commit()
        answer = group_details(conn, group_id, g.user_id)
    finally:
        conn.close()
    return jsonify(answer), 200


# Adds people to a group. Admins only. Body: {"user_ids": [...]}. Like at creation, the people whose settings do not allow
# it are left out and only counted ("not_added").
@app.route("/api/groups/<int:group_id>/members", methods=["POST"])
@token_required
def add_group_members(group_id):
    if too_many_requests(_group_change_times, g.user_id, GROUP_CHANGES_PER_MINUTE):
        return too_many_answer()
    ids = id_list(json_object().get("user_ids"))
    if ids is None:
        return api_error("group_members_invalid", "The list of members is not valid", 400)
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        role = group_role(conn, group_id, g.user_id)
        if role is None:
            return api_error("group_not_found", "Group not found", 404)
        if role != "admin":
            return api_error("not_group_admin", "Only an admin can do that", 403)
        allowed, refused = people_to_add(conn, group_id, g.user_id, ids)
        current = group_member_ids(conn, group_id)
        if len(current) + len(allowed) > MAX_GROUP_MEMBERS:
            return api_error("group_full", f"A group has at most {MAX_GROUP_MEMBERS} members", 400)
        conn.executemany(
            "INSERT INTO chat_group_members (group_id, user_id, role) VALUES (?, ?, 'member')",
            [(group_id, user_id) for user_id in allowed]
        )
        if allowed:
            tell_group(conn, (current | set(allowed)) - {g.user_id}, "group-changed", group_id)
        conn.commit()
        answer = group_details(conn, group_id, g.user_id)
    finally:
        conn.close()
    answer["not_added"] = refused
    return jsonify(answer), 200


# Removes a person from a group: an admin removes anybody, a member can remove only himself (leave). The copies that
# were made for the person are deleted, so he cannot read the group any more. When the last admin goes, the member who
# joined first becomes the admin; when the last person goes, the group is deleted.
@app.route("/api/groups/<int:group_id>/members/<int:user_id>", methods=["DELETE"])
@token_required
def remove_group_member(group_id, user_id):
    if too_many_requests(_group_change_times, g.user_id, GROUP_CHANGES_PER_MINUTE):
        return too_many_answer()
    doomed_files = []       # the files of a group that is deleted now (removed from the disk after the commit)
    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        role = group_role(conn, group_id, g.user_id)
        if role is None:
            return api_error("group_not_found", "Group not found", 404)
        if user_id != g.user_id and role != "admin":
            return api_error("not_group_admin", "Only an admin can do that", 403)
        if group_role(conn, group_id, user_id) is None:
            conn.rollback()
            return jsonify({"status": "success", "group_deleted": False}), 200     # he is not in the group: nothing to do
        conn.execute("DELETE FROM chat_group_members WHERE group_id = ? AND user_id = ?", (group_id, user_id))
        conn.execute(
            "DELETE FROM group_message_copies WHERE recipient_id = ? "
            "AND message_id IN (SELECT id FROM group_messages WHERE group_id = ?)", (user_id, group_id)
        )
        conn.execute(
            "DELETE FROM group_messages WHERE group_id = ? "
            "AND NOT EXISTS (SELECT 1 FROM group_message_copies c WHERE c.message_id = group_messages.id)", (group_id,)
        )
        remaining = group_member_ids(conn, group_id)
        if not remaining:
            doomed_files = [r[0] for r in conn.execute("SELECT id FROM attachments WHERE group_id = ?", (group_id,))]
            conn.execute("DELETE FROM attachments WHERE group_id = ?", (group_id,))
            conn.execute("DELETE FROM chat_groups WHERE id = ?", (group_id,))     # the rest goes with it (ON DELETE CASCADE)
        else:
            if conn.execute(
                "SELECT 1 FROM chat_group_members WHERE group_id = ? AND role = 'admin'", (group_id,)
            ).fetchone() is None:
                conn.execute(
                    "UPDATE chat_group_members SET role = 'admin' WHERE group_id = ? AND user_id = "
                    "(SELECT user_id FROM chat_group_members WHERE group_id = ? ORDER BY joined_at, user_id LIMIT 1)",
                    (group_id, group_id)
                )
            tell_group(conn, remaining, "group-changed", group_id)
        tell_group(conn, [user_id], "group-removed", group_id)      # the person (on all his devices) drops the chat
        conn.commit()
    finally:
        conn.close()
    for attachment_id in doomed_files:
        remove_upload_file(attachment_id)
    return jsonify({"status": "success", "group_deleted": not remaining}), 200


# Sends a message to a group. Body: {"copies": [{"recipient_id", "text", "nonce"}, ...]}: one copy for EVERY current
# member, the sender included. The list has to match the members exactly: if somebody joined or left in the meantime the
# answer is "members_changed" (409), and the client asks for the members again and repeats. That is what keeps a person
# who left from getting copies and a new member from missing them.
@app.route("/api/groups/<int:group_id>/messages", methods=["POST"])
@token_required
def send_group_message(group_id):
    if too_many_requests(_group_message_times, g.user_id, GROUP_MESSAGES_PER_MINUTE):
        return too_many_answer()
    body = json_object()
    copies = body.get("copies")
    invalid = api_error("group_message_invalid", "The message could not be sent", 400)
    # The files of the message (uploaded with ?group_id=...): the server cannot look inside the copies, so the client
    # lists their ids, exactly like in a personal message.
    attachment_ids = attachment_id_list(body.get("attachments"))
    if attachment_ids is None:
        return api_error("attachment_invalid", "An attachment is not valid or was already used", 400)
    if not isinstance(copies, list) or not copies or len(copies) > MAX_GROUP_MEMBERS:
        return invalid
    parsed = {}
    for item in copies:
        if not isinstance(item, dict):
            return invalid
        recipient_id = as_user_id(item.get("recipient_id"))
        text, nonce = item.get("text"), item.get("nonce")
        if (recipient_id is None or recipient_id in parsed
                or not isinstance(text, str) or not 0 < len(text) <= MAX_GROUP_COPY_CHARS
                or not isinstance(nonce, str) or not 0 < len(nonce) <= MAX_NONCE_CHARS):
            return invalid
        parsed[recipient_id] = (text, nonce)

    conn = get_db_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        members = group_member_ids(conn, group_id)
        if g.user_id not in members:
            return api_error("group_not_found", "Group not found", 404)
        if set(parsed) != members:
            return api_error("members_changed", "The members of the group have changed", 409)
        message_id = conn.execute(
            "INSERT INTO group_messages (group_id, sender_id) VALUES (?, ?)", (group_id, g.user_id)
        ).lastrowid
        conn.executemany(
            "INSERT INTO group_message_copies (message_id, recipient_id, text, nonce) VALUES (?, ?, ?, ?)",
            [(message_id, recipient_id, text, nonce) for recipient_id, (text, nonce) in parsed.items()]
        )
        # Every file must be an unclaimed upload of this user for THIS group. All or nothing: if one is wrong, nothing is
        # stored (closing the connection without a commit undoes the message). A "members_changed" answer came before
        # this, so the files stay unclaimed and the client can send the message again with the same files.
        for attachment_id in attachment_ids:
            claimed = conn.execute(
                "UPDATE attachments SET claimed = 1 WHERE id = ? AND uploader_id = ? AND group_id = ? AND claimed = 0",
                (attachment_id, g.user_id, group_id)
            )
            if claimed.rowcount != 1:
                return api_error("attachment_invalid", "An attachment is not valid or was already used", 400)
        sender = conn.execute("SELECT username FROM users WHERE id = ?", (g.user_id,)).fetchone()
        group = conn.execute("SELECT name FROM chat_groups WHERE id = ?", (group_id,)).fetchone()
        for recipient_id in members - {g.user_id}:
            add_event(conn, recipient_id, "group-message", {
                "group_id": group_id, "group_name": group["name"], "from": g.user_id,
                "from_username": sender["username"] if sender else "", "message_id": message_id,
            })
        timestamp = conn.execute("SELECT timestamp FROM group_messages WHERE id = ?", (message_id,)).fetchone()["timestamp"]
        conn.commit()
    finally:
        conn.close()
    return jsonify({"id": message_id, "group_id": group_id, "sender_id": g.user_id, "timestamp": timestamp}), 201


# The messages of a group as they were made for the user (his own copies), oldest first. Members only.
@app.route("/api/groups/<int:group_id>/messages", methods=["GET"])
@token_required
def get_group_messages(group_id):
    conn = get_db_connection()
    if group_role(conn, group_id, g.user_id) is None:
        conn.close()
        return api_error("group_not_found", "Group not found", 404)
    rows = conn.execute("""
        SELECT m.id, m.sender_id, u.username AS sender_username, m.timestamp, c.text, c.nonce
        FROM group_messages m
        JOIN group_message_copies c ON c.message_id = m.id AND c.recipient_id = ?
        JOIN users u ON u.id = m.sender_id
        WHERE m.group_id = ?
        ORDER BY m.timestamp ASC, m.id ASC  -- id breaks ties: timestamp has 1 second resolution
    """, (g.user_id, group_id)).fetchall()
    conn.close()
    return jsonify([
        {"id": r["id"], "group_id": group_id, "sender_id": r["sender_id"], "sender_username": r["sender_username"],
         "text": r["text"], "nonce": r["nonce"], "timestamp": r["timestamp"]}
        for r in rows
    ]), 200



# For the health check of a host (Render: Settings, Health Check Path = /healthz). It answers while the server is up and
# touches nothing.
@app.route("/healthz", methods=["GET", "HEAD"])
def healthz():
    return jsonify({"status": "ok"}), 200


def prepare_server():
    """What has to be done before the first request, HOWEVER the server is started: `python app.py`, `flask run` or
    gunicorn (which never runs the block under __name__ == "__main__": without this the tables were not created and
    every request failed). Safe to run again; start gunicorn with --preload, so that it runs once and not in every worker."""
    init_db()
    cleanup_orphan_attachments()   # leftovers of failed sends from before the server was stopped
    cleanup_events()


prepare_server()

if __name__ == "__main__":
    # Only for working on the project. The debugger of Flask lets anybody who can reach the port run code, so it is
    # off unless FLASK_DEBUG=1 is set; a real server is started with gunicorn (see the README).
    app.run(debug=os.getenv("FLASK_DEBUG") == "1", port=int(os.getenv("PORT", "5000")))