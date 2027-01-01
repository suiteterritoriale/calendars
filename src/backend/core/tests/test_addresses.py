"""Unit tests for :mod:`core.addresses`."""

from core.addresses import ascii_lower

KELVIN_SIGN = "K"  # str.lower() gives "k"


def test_ascii_lower_folds_ascii_uppercase():
    """A-Z become a-z."""
    assert ascii_lower("John.DOE@Example.COM") == "john.doe@example.com"


def test_ascii_lower_leaves_non_ascii_untouched():
    """A look-alike never becomes the ASCII letter it looks like."""
    assert f"nic{KELVIN_SIGN}".lower() == "nick"
    assert ascii_lower(f"nic{KELVIN_SIGN}") == f"nic{KELVIN_SIGN}"
    assert ascii_lower("JOSÉ") == "josÉ"
