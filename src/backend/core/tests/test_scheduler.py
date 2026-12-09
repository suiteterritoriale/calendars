"""Tests for the periodic task schedule."""

from datetime import datetime, timedelta

from apscheduler.triggers.cron import CronTrigger
from dramatiq_crontab import scheduler as registry

import core.tasks  # pylint: disable=unused-import

from calendars import scheduler


def test_mailbox_sync_runs_every_15_minutes():
    """The scheduler sends the sync of all mailbox ACLs every 15 minutes."""
    jobs = {job.name: job for job in registry.get_jobs()}

    trigger = jobs["sync_all_mailbox_acls"].trigger
    assert isinstance(trigger, CronTrigger)
    assert str(trigger.fields[CronTrigger.FIELD_NAMES.index("minute")]) == "*/15"


def test_resume_skips_a_run_of_the_past():
    """A new holder of the lock does not send a run that is already late."""
    sched = scheduler._build_scheduler()  # pylint: disable=protected-access
    try:
        now = datetime.now(sched.timezone)
        for job in sched.get_jobs():
            job.modify(next_run_time=now - timedelta(milliseconds=500))

        scheduler._resume(sched)  # pylint: disable=protected-access

        assert sched.get_jobs()
        for job in sched.get_jobs():
            assert job.next_run_time > now
    finally:
        sched.shutdown(wait=False)
