"""Tests for the periodic task schedule."""

import time
from datetime import datetime, timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from dramatiq_crontab import scheduler as registry
from dramatiq_crontab.conf import get_settings
from redis.exceptions import TimeoutError as RedisTimeoutError

import core.tasks  # pylint: disable=unused-import

from calendars import scheduler

# pylint: disable=protected-access,no-member


class StalledLock:
    """Lock whose renewal hangs, then fails like a Redis read timeout."""

    def __init__(self, stall):
        self.stall = stall

    def extend(self, *_args, **_kwargs):
        """Hang, then fail."""
        time.sleep(self.stall)
        raise RedisTimeoutError("Timeout reading from socket")

    def release(self):
        """Release nothing."""


def test_mailbox_sync_runs_every_15_minutes():
    """The scheduler sends the sync of all mailbox ACLs every 15 minutes."""
    jobs = {job.name: job for job in registry.get_jobs()}

    trigger = jobs["sync_all_mailbox_acls"].trigger
    assert isinstance(trigger, CronTrigger)
    assert str(trigger.fields[CronTrigger.FIELD_NAMES.index("minute")]) == "*/15"


def test_resume_skips_a_run_of_the_past():
    """A new holder of the lock does not send a run that is already late."""
    sched = scheduler._build_scheduler()
    try:
        now = datetime.now(sched.timezone)
        for job in sched.get_jobs():
            job.modify(next_run_time=now - timedelta(milliseconds=500))

        scheduler._resume(sched)

        assert sched.get_jobs()
        for job in sched.get_jobs():
            assert job.next_run_time > now
    finally:
        sched.shutdown(wait=False)


def test_no_task_is_sent_after_the_lease_expires():
    """A stalled renewal does not let the scheduler send after the lease.

    Another worker can take the lock when its TTL expires. The stalled worker
    must not send tasks from that time on.
    """
    ttl = 0.3
    sent = []
    lease = scheduler.Lease()
    sched = BackgroundScheduler()
    sched.add_job(
        scheduler._when_held(lambda: sent.append(time.monotonic()), lease),
        IntervalTrigger(seconds=0.02),
    )
    sched.start(paused=True)
    try:
        since = time.monotonic()
        lease.confirm(since, ttl)
        scheduler._hold(StalledLock(stall=1.0), sched, lease, refresh=0.1, ttl=ttl)
        stopped = time.monotonic()
    finally:
        sched.shutdown(wait=False)

    assert stopped - since > 1.0
    assert sent
    assert max(sent) < since + ttl


def test_lock_client_has_bounded_timeouts():
    """A Redis call of the lock cannot hang longer than REDIS_TIMEOUT."""
    lock = scheduler._make_lock("redis://redis:6379/0", ttl=10)

    options = lock.redis.connection_pool.connection_kwargs
    assert options["socket_timeout"] == scheduler.REDIS_TIMEOUT
    assert options["socket_connect_timeout"] == scheduler.REDIS_TIMEOUT


def test_renewal_ends_before_the_lock_expires():
    """A renewal that times out ends before the lock expires in Redis."""
    conf = get_settings()

    assert conf.LOCK_REFRESH_INTERVAL + scheduler.REDIS_TIMEOUT < conf.LOCK_TIMEOUT
