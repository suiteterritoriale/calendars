"""Delete the dramatiq task history of the Django admin by creation date.

By default, delete the rows created 30 days ago or before, for all statuses.
A later update of a row does not change its age. ``--days 0`` deletes all the
rows. The purge does not cancel a task that is in the queue or that runs.
"""

from argparse import ArgumentParser
from typing import Any

from django.core.management.base import BaseCommand, CommandError

from django_dramatiq.models import Task

SECONDS_PER_DAY = 24 * 60 * 60


class Command(BaseCommand):
    """Purge the task history."""

    help = "Delete the task history by creation date. This does not cancel a task."

    def add_arguments(self, parser: ArgumentParser) -> None:
        """Add the options."""
        parser.add_argument(
            "--days",
            type=int,
            default=30,
            help="Minimum age in days of the rows to delete. 0 deletes all rows.",
        )

    def handle(self, *args: Any, **options: Any) -> None:
        """Run the purge."""
        days = options["days"]
        if days < 0:
            raise CommandError("--days must be 0 or more.")
        Task.tasks.delete_old_tasks(days * SECONDS_PER_DAY)
        self.stdout.write(
            self.style.SUCCESS(f"Purged the task history, minimum age {days} day(s).")
        )
