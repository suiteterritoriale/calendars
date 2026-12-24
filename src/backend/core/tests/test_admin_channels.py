"""Tests for channel token rotation in the Django admin."""

from django.contrib.auth.models import Permission
from django.urls import reverse

import pytest

from core import factories

pytestmark = pytest.mark.django_db


@pytest.fixture(name="channel")
def fixture_channel(client, settings, permission):
    """Sign in a staff member with one channel permission."""
    settings.STORAGES = {
        **settings.STORAGES,
        "staticfiles": {
            "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"
        },
    }
    staff = factories.UserFactory(is_staff=True)
    staff.user_permissions.add(
        Permission.objects.get(content_type__app_label="core", codename=permission)
    )
    client.force_login(staff)
    return factories.ChannelFactory(scope_level="global", user=staff)


@pytest.mark.parametrize("permission", ["view_channel", "change_channel"])
def test_rotate_token(client, channel, permission):
    """Only staff with change permission can see and use the rotation button."""
    url = reverse("admin:core_channel_rotate_token", args=[channel.pk])
    form = client.get(reverse("admin:core_channel_change", args=[channel.pk]))
    assert form.status_code == 200
    old_token = channel.encrypted_settings["token"]
    response = client.post(url)
    channel.refresh_from_db()

    if permission == "view_channel":
        assert response.status_code == 403
        assert channel.verify_token(old_token)
        assert url not in form.content.decode()
    else:
        assert response.status_code == 200
        assert not channel.verify_token(old_token)
        assert url in form.content.decode()
        assert channel.encrypted_settings["token"] in response.content.decode()


@pytest.mark.parametrize("permission", ["view_channel", "change_channel"])
def test_regenerate_tokens(client, channel, permission):
    """The bulk action requires the same permission as single rotation."""
    url = reverse("admin:core_channel_changelist")
    listing = client.get(url)
    assert listing.status_code == 200
    old_token = channel.encrypted_settings["token"]
    response = client.post(
        url, {"action": "regenerate_tokens", "_selected_action": str(channel.pk)}
    )
    channel.refresh_from_db()

    if permission == "view_channel":
        assert channel.verify_token(old_token)
        assert "regenerate_tokens" not in listing.content.decode()
    else:
        assert response.status_code == 200
        assert not channel.verify_token(old_token)
        assert "regenerate_tokens" in listing.content.decode()
        assert channel.encrypted_settings["token"] in response.content.decode()


def test_rotation_without_channel_permission(client) -> None:
    """Staff with no channel permission cannot rotate a token."""
    staff = factories.UserFactory(is_staff=True)
    client.force_login(staff)
    channel = factories.ChannelFactory(scope_level="global", user=staff)
    old_token = channel.encrypted_settings["token"]

    single = client.post(reverse("admin:core_channel_rotate_token", args=[channel.pk]))
    bulk = client.post(
        reverse("admin:core_channel_changelist"),
        {"action": "regenerate_tokens", "_selected_action": str(channel.pk)},
    )
    channel.refresh_from_db()

    assert single.status_code == 403
    assert bulk.status_code == 403
    assert channel.verify_token(old_token)
