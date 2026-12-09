"""Case normalization for email addresses.

Only ``A-Z`` is lowercased. Unicode ``str.lower()`` maps some non-ASCII
code points onto ASCII (U+212A KELVIN SIGN gives ``k``). A look-alike
address could then resolve to the account of another user.
"""

import string

_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def ascii_lower(value: str) -> str:
    """Lowercase ``A-Z``, leaving every other code point untouched."""
    return value.translate(_ASCII_LOWER)
