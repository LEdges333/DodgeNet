import os
import sqlite3

from dotenv import load_dotenv

from account_rules import username_skeleton

load_dotenv("key.env")      # DODGENET_DATA_DIR may be set there (the same file as the other settings)

# Where the data is kept (the database here, the uploaded files in app.py). DODGENET_DATA_DIR is a folder that survives a
# restart: on Render the mount path of a Persistent Disk (paid instances only), for example /var/data. Without it the
# database is in the folder the server is started from, as before. A free Render instance has no such folder: whatever is
# written to its disk is lost at every deploy, restart and after 15 minutes without requests.
DATA_DIR = os.getenv("DODGENET_DATA_DIR", "")
DB_NAME = os.path.join(DATA_DIR, "dodgenet.db")


def init_db():
    if DATA_DIR:
        os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()

    
    # user table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            public_key TEXT
        )
    ''')
    # messages table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender_id INTEGER NOT NULL,
            receiver_id INTEGER NOT NULL,     
            text TEXT NOT NULL,
            nonce TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(sender_id) REFERENCES users(id),
            FOREIGN KEY(receiver_id) REFERENCES users(id)
        )
    ''')
    
    # contacts table
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS contacts (
            user_id INTEGER NOT NULL,
            contact_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, contact_id),
            FOREIGN KEY (user_id) REFERENCES users (id),
            FOREIGN KEY (contact_id) REFERENCES users (id)
        )
    ''')
    # Profile photo: a small image stored in the users table (the browser shrinks it to 256x256 first).
    # CREATE TABLE IF NOT EXISTS does not change an existing table, so the columns are added here
    # if they are missing; this works for new and for old databases.
    user_columns = {row[1] for row in cursor.execute("PRAGMA table_info(users)")}
    if 'avatar' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN avatar BLOB")
    if 'avatar_type' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN avatar_type TEXT")
    if 'avatar_version' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0")
    # Version of the login tokens of the account: a token works only while its "tv" equals this number.
    # Logout and password change raise it, which cancels every token given before.
    if 'token_version' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0")

    # The "skeleton" of the name (see account_rules.py): two names with the same skeleton look like one name, so the column
    # is UNIQUE. Old accounts get theirs here. If two old accounts look alike, the older one keeps the plain skeleton and
    # the other gets "<skeleton>~<id>" ("~" cannot be in a name, so nobody can ask for it): both can still sign in, and
    # nobody new can take a name that looks like either of them.
    if 'username_key' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN username_key TEXT")
    unkeyed = cursor.execute("SELECT id, username FROM users WHERE username_key IS NULL ORDER BY id").fetchall()
    if unkeyed:
        taken = {row[0] for row in cursor.execute("SELECT username_key FROM users WHERE username_key IS NOT NULL")}
        for user_id, username in unkeyed:
            key = username_skeleton(username)
            if key in taken:
                print(f"init_db: the name {username!r} (id {user_id}) looks like the name of another account")
                key = f"{key}~{user_id}"
            taken.add(key)
            cursor.execute("UPDATE users SET username_key = ? WHERE id = ?", (key, user_id))
    cursor.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_key ON users (username_key)")

    # attachments table: metadata only. 
    # The file itself is stored on disk (backend/uploads/<id>)
    # and is ciphertext: the server never sees file contents, names or types.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS attachments (
            id TEXT PRIMARY KEY,
            uploader_id INTEGER NOT NULL,
            recipient_id INTEGER NOT NULL,
            size INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (uploader_id) REFERENCES users (id),
            FOREIGN KEY (recipient_id) REFERENCES users (id)
        )
    ''')
    # Privacy settings of a person (see PRIVACY_OPTIONS in app.py) and the people he has blocked.
    user_columns = {row[1] for row in cursor.execute("PRAGMA table_info(users)")}
    for column, default in (("privacy_message", "everyone"), ("privacy_add", "everyone"),
                            ("privacy_call", "contacts"), ("privacy_photo", "contacts"),
                            ("privacy_group", "contacts")):
        if column not in user_columns:
            # the defaults are what the app did before the settings existed
            cursor.execute(f"ALTER TABLE users ADD COLUMN {column} TEXT NOT NULL DEFAULT '{default}'")
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS blocks (
            blocker_id INTEGER NOT NULL,
            blocked_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users (id),
            FOREIGN KEY (blocked_id) REFERENCES users (id)
        )
    ''')

    # Events for the clients: "you have a new message", later "someone is calling you". A client asks for the events
    # that are newer than the last one it has seen (GET /api/events). They are short-lived: see EVENT_TTL_MINUTES.
    # The data of an event never contains message text: only who wrote and which message it is.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            data TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_events_user ON events (user_id, id)")
    # Calls that were allowed to start (see call_signal in app.py). The signals after the first one ("calling you") are
    # passed on only while such a record is fresh. One row per pair of people, the smaller id first.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS call_sessions (
            user_a INTEGER NOT NULL,
            user_b INTEGER NOT NULL,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_a, user_b)
        )
    ''')

    # Groups (see the section "Groups" in app.py). Every member gets his own encrypted copy of every message, so there
    # is no key of the group to keep. "role" is "admin" or "member". The table is not called "groups": GROUPS is an SQL word.
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS chat_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            creator_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (creator_id) REFERENCES users (id)
        )
    ''')
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS chat_group_members (
            group_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id) REFERENCES chat_groups (id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_group_members_user ON chat_group_members (user_id)")
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS group_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            group_id INTEGER NOT NULL,
            sender_id INTEGER NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (group_id) REFERENCES chat_groups (id) ON DELETE CASCADE,
            FOREIGN KEY (sender_id) REFERENCES users (id)
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages (group_id, id)")
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS group_message_copies (
            message_id INTEGER NOT NULL,
            recipient_id INTEGER NOT NULL,
            text TEXT NOT NULL,
            nonce TEXT NOT NULL,
            PRIMARY KEY (message_id, recipient_id),
            FOREIGN KEY (message_id) REFERENCES group_messages (id) ON DELETE CASCADE,
            FOREIGN KEY (recipient_id) REFERENCES users (id)
        )
    ''')

    # "claimed" = the file belongs to a sent message. An upload starts as 0 (not claimed) and becomes 1 when the
    # message that contains it is sent; files that stay at 0 are leftovers of a failed send and are cleaned up.
    # DEFAULT 1 on purpose: files that already exist are assumed to be in use (their messages are encrypted,
    # the server cannot check), so the cleanup never touches them.
    attachment_columns = {row[1] for row in cursor.execute("PRAGMA table_info(attachments)")}
    if 'claimed' not in attachment_columns:
        cursor.execute("ALTER TABLE attachments ADD COLUMN claimed INTEGER NOT NULL DEFAULT 1")

    # The file of a group message: group_id is the group (NULL for a personal message). The file is stored once and every
    # member of the group may download it; the key that opens it is inside the encrypted copy of the message that each
    # member has. recipient_id is NOT NULL, so for a group file it holds the uploader and means nothing.
    if 'group_id' not in attachment_columns:
        cursor.execute("ALTER TABLE attachments ADD COLUMN group_id INTEGER")

    conn.commit()
    conn.close()

if __name__ == "__main__":
    init_db()