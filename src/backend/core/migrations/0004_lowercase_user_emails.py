"""Put the user emails in lowercase.

Only A-Z is lowercased, as in ``core.addresses``. The table is inlined so
that this migration does not change if that module changes. The CalDAV
migration 003 fixes the channel paths.
"""

import string

from django.db import migrations

ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def forwards(apps, schema_editor):
    """Put the emails in lowercase."""
    User = apps.get_model("core", "User")

    for user in User.objects.filter(email__regex=r"[A-Z]"):
        user.email = user.email.translate(ASCII_LOWER)
        user.save(update_fields=["email"])


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0003_channel_scope_level"),
    ]

    operations = [
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
