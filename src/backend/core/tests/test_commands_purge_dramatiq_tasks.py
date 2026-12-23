"""Tests for the purge of the task history."""

# pylint: disable=missing-function-docstring

from datetime import timedelta
from unittest import mock

from django.core.management import CommandError, call_command
from django.utils import timezone

import pytest
from django_dramatiq.models import Task
from dramatiq import Message

from core.tasks import purge_dramatiq_tasks_task

pytestmark = pytest.mark.django_db


def test_purge_deletes_the_tasks_older_than_the_age():
    old = Task.tasks.create_or_update_from_message(
        Message(queue_name="default", actor_name="a", args=(), kwargs={}, options={})
    )
    recent = Task.tasks.create_or_update_from_message(
        Message(queue_name="default", actor_name="b", args=(), kwargs={}, options={})
    )
    Task.tasks.filter(id=old.id).update(created_at=timezone.now() - timedelta(days=8))
    Task.tasks.filter(id=recent.id).update(
        created_at=timezone.now() - timedelta(days=6)
    )

    call_command("purge_dramatiq_tasks", days=7)

    assert [str(pk) for pk in Task.tasks.values_list("id", flat=True)] == [recent.id]


def test_purge_keeps_30_days_by_default():
    task = Task.tasks.create_or_update_from_message(
        Message(queue_name="default", actor_name="a", args=(), kwargs={}, options={})
    )
    Task.tasks.filter(id=task.id).update(created_at=timezone.now() - timedelta(days=29))

    call_command("purge_dramatiq_tasks")

    assert Task.tasks.exists()


def test_purge_with_0_days_deletes_all_the_tasks():
    Task.tasks.create_or_update_from_message(
        Message(queue_name="default", actor_name="a", args=(), kwargs={}, options={})
    )

    call_command("purge_dramatiq_tasks", days=0)

    assert not Task.tasks.exists()


def test_purge_refuses_a_negative_age():
    Task.tasks.create_or_update_from_message(
        Message(queue_name="default", actor_name="a", args=(), kwargs={}, options={})
    )

    with pytest.raises(CommandError, match="--days"):
        call_command("purge_dramatiq_tasks", days=-1)

    assert Task.tasks.exists()


def test_task_calls_the_command():
    with mock.patch("core.tasks.call_command") as command:
        purge_dramatiq_tasks_task.fn()

    command.assert_called_once_with("purge_dramatiq_tasks")
