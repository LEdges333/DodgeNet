"""Rules for user names and passwords.

Names. Two accounts must never be able to look like one name, because in a messenger that is impersonation: "Alice" and
"alice", "Иван" and "иван" (SQLite lower() only knows ASCII), "аlice" with a Cyrillic "а", "paypaI" with a capital i,
"jarnes" for "james", the same name in full-width letters. So a name is
  - normalized (NFKC: full-width and other compatibility forms become the ordinary letters, and a letter with an accent
    typed in two ways becomes one) and kept in that form;
  - made of the letters of ONE alphabet (plus digits, dots, hyphens, underscores): a Latin name with one Cyrillic letter is
    refused. Japanese (Han + Hiragana + Katakana) and Korean (Hangul + Han) are the usual exceptions;
  - given a "skeleton" (username_skeleton): the name with the case, the accents, the separators and the letters that look
    alike removed. Two names with the same skeleton cannot both exist (the column users.username_key is UNIQUE).

Passwords. Length (10 to 128 characters), not made of one repeated character or of a run ("abcdefghij", "1234567890", a row
of the keyboard) or of a repeated block, not in the list of common passwords (also with digits or signs around it and with
the usual letter-to-digit swaps: "P@ssw0rd2024!"), and not containing the login or the first part of the e-mail address.
There are no rules like "one capital, one digit, one sign": they make people write "Password1!" and nothing more.
"""
import os
import re
import unicodedata

# ---------------------------------------------------------------------------------------------------------- names
USERNAME_PATTERN = re.compile(r"^[\w.\-]{2,32}$")       # letters of any language, digits, _ . -

# Lowercase letters of other alphabets that look like a Latin letter (used on names after casefold()).
_LOOKALIKES = {
    # Cyrillic
    "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d",
    "һ": "h", "ӏ": "l", "ԛ": "q", "ԝ": "w", "к": "k", "м": "m", "ү": "y",
    # Greek
    "ο": "o", "α": "a", "ν": "v", "ρ": "p", "ι": "i", "υ": "u", "κ": "k", "χ": "x",
    # Armenian
    "օ": "o", "ո": "n", "ս": "u",
    # Latin letters of other shapes
    "ı": "i", "ɡ": "g", "ɑ": "a", "ʋ": "v",
}

_JAPANESE = {"HAN", "HIRAGANA", "KATAKANA"}
_KOREAN = {"HAN", "HANGUL"}


def normalize_username(value):
    """The name as it is kept: NFKC, without the spaces around it. Anything that is not a text is an empty name."""
    if not isinstance(value, str):
        return ""
    return unicodedata.normalize("NFKC", value).strip()


def _script_of(char):
    """The alphabet of a character (its first word in the Unicode name), or None for digits and separators."""
    if char.isdigit() or char in "_.-":
        return None
    try:
        word = unicodedata.name(char).split(" ")[0]
    except ValueError:
        return "UNKNOWN"
    if word == "CJK":
        return "HAN"
    if word.startswith("KATAKANA-HIRAGANA"):      # the prolonged sound mark of Japanese
        return None
    return word


def has_mixed_scripts(name):
    scripts = {s for s in map(_script_of, name) if s}
    return len(scripts) > 1 and not (scripts <= _JAPANESE or scripts <= _KOREAN)


def username_problem(name):
    """The error code of the first problem of an (already normalized) name, or None."""
    if not USERNAME_PATTERN.match(name):
        return "username_invalid"
    if has_mixed_scripts(name):
        return "username_mixed_script"
    return None


def username_skeleton(name):
    """What two names must differ in to be different names: see the top of this file. Names with the same case-folded
    text always have the same skeleton."""
    text = unicodedata.normalize("NFKC", name)
    text = unicodedata.normalize("NFD", text.casefold())
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")          # accents
    text = "".join(_LOOKALIKES.get(c, c) for c in text)
    text = re.sub(r"[_.\-]", "", text)                                            # separators
    # i, l, 1 and | are one shape in many fonts (a capital i is a small L); 0 is an o
    text = text.replace("i", "l").replace("1", "l").replace("|", "l").replace("0", "o")
    text = text.replace("rn", "m").replace("vv", "w")
    return unicodedata.normalize("NFC", text) or name.casefold()


# ------------------------------------------------------------------------------------------------------- passwords
MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_LENGTH = 128

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "common_passwords.txt"), encoding="utf-8") as _file:
    COMMON_PASSWORDS = {line.strip().casefold() for line in _file if line.strip()}

_KEYBOARD_ROWS = "qwertyuiopasdfghjklzxcvbnm" + "1234567890" + "йцукенгшщзхъфывапролджэячсмитьбю"
_LEET = (
    str.maketrans("013457@$!", "oieasta" + "si"),       # 1 as an i ...
    str.maketrans("013457@$!", "oleasta" + "sl"),       # ... and as an l
)


def _is_run(text):
    """One step up or down all the way ("abcdefghij", "9876543210"), or a piece of a row of the keyboard."""
    steps = {ord(b) - ord(a) for a, b in zip(text, text[1:])}
    if steps in ({1}, {-1}):
        return True
    return text in _KEYBOARD_ROWS or text[::-1] in _KEYBOARD_ROWS


def _is_repeated_block(text):
    return any(len(text) % k == 0 and text == text[:k] * (len(text) // k) for k in range(1, len(text) // 2 + 1))


def _is_common(text):
    """The password itself, without the digits and signs at its ends, and with the letters swapped for digits turned
    back, is a common one."""
    def trimmed(s):
        return re.sub(r"^[\W\d_]+|[\W\d_]+$", "", s)
    for candidate in {text, *(text.translate(table) for table in _LEET)}:
        if candidate in COMMON_PASSWORDS or trimmed(candidate) in COMMON_PASSWORDS:
            return True
    return False


def password_problem(password, username="", email=""):
    """The error code of the first problem of a new password, or None. Spaces are part of a password and are kept."""
    if not isinstance(password, str):
        return "password_too_short"
    if len(password) < MIN_PASSWORD_LENGTH:
        return "password_too_short"
    if len(password) > MAX_PASSWORD_LENGTH:
        return "password_too_long"
    text = password.casefold()
    if len(set(text)) < 5 or _is_run(text) or _is_repeated_block(text):
        return "password_too_simple"
    if _is_common(text):
        return "password_too_common"
    for word in (username, str(email).split("@")[0]):
        word = word.casefold()
        if len(word) >= 4 and word in text:
            return "password_has_username"
    return None


# ------------------------------------------------------------------------------------------------ the messages
MESSAGES = {
    "username_invalid": "The name must be 2 to 32 characters: letters, digits, dots, hyphens and underscores",
    "username_mixed_script": "Use letters of one alphabet in a name, for example only Latin or only Cyrillic",
    "username_too_similar": "This name is too similar to a name that is already taken",
    "password_too_short": f"The password must be at least {MIN_PASSWORD_LENGTH} characters long",
    "password_too_long": f"The password must be at most {MAX_PASSWORD_LENGTH} characters long",
    "password_too_simple": "This password is too simple: it repeats or runs through the same characters",
    "password_too_common": "This password is too common. Choose another one",
    "password_has_username": "The password must not contain your login or the first part of your e-mail address",
}
