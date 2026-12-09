"""Periodic task scheduler that runs in the worker.

Each worker starts this function as a dramatiq ``--fork-function`` process.
All the scheduler processes try to get one Redis lock. Only the process that
holds the lock sends the periodic tasks. When this process stops, the lock
becomes free and another worker takes it.

The ``@cron`` decorators in the ``tasks`` modules declare the schedule.

dramatiq starts this function once and does not restart it. Thus the function
must not return. It loops until the process gets a signal.
"""

import logging
import time
from datetime import datetime

from django.utils import timezone

from apscheduler.schedulers.background import BackgroundScheduler
from dramatiq_crontab import scheduler as registry
from dramatiq_crontab import utils
from dramatiq_crontab.conf import get_settings
from redis.exceptions import RedisError

logger = logging.getLogger(__name__)


def _build_scheduler():
    """Return a paused scheduler with the ``@cron`` jobs.

    The ``@cron`` decorators add the jobs to the scheduler of dramatiq-crontab,
    which never starts. This function copies the jobs to a scheduler that can
    pause and resume when the lock changes hands.
    """
    sched = BackgroundScheduler(timezone=timezone.get_default_timezone())
    for job in registry.get_jobs():
        sched.add_job(
            job.func,
            trigger=job.trigger,
            args=job.args,
            kwargs=job.kwargs,
            id=job.id,
            name=job.name,
            replace_existing=True,
        )
    sched.start(paused=True)
    return sched


def _resume(sched):
    """Resume the scheduler from the next future run of each job.

    A paused scheduler keeps the past run times of its jobs. On resume, it
    runs a job that is late by less than its misfire grace time. The previous
    holder of the lock possibly sent this run already.
    """
    now = datetime.now(sched.timezone)
    for job in sched.get_jobs():
        job.modify(next_run_time=job.trigger.get_next_fire_time(None, now))
    sched.resume()


def run_scheduler():
    """Get the scheduler lock and send the periodic tasks while it is held.

    On SIGTERM, dramatiq raises ``SystemExit`` in this process. The ``finally``
    blocks then release the lock.
    """
    conf = get_settings()
    refresh = conf.LOCK_REFRESH_INTERVAL  # pylint: disable=no-member
    ttl = conf.LOCK_TIMEOUT  # pylint: disable=no-member
    lock = utils.lock

    sched = _build_scheduler()
    logger.info("Scheduler ready with %d job(s).", len(sched.get_jobs()))

    if isinstance(lock, utils.FakeLock):
        logger.warning(
            "No Redis URL for the scheduler lock. Run one worker only, "
            "or the periodic tasks run more than once."
        )
        try:
            sched.resume()
            while True:
                time.sleep(refresh)
        finally:
            sched.shutdown(wait=False)
        return

    try:
        while True:
            try:
                acquired = lock.acquire(blocking=True, blocking_timeout=refresh)
            except RedisError:
                logger.exception("Cannot reach Redis to get the scheduler lock.")
                time.sleep(refresh)
                continue
            if not acquired:
                continue
            logger.info("This worker holds the scheduler lock.")
            try:
                _resume(sched)
                # extend() raises LockError when the lock has another owner,
                # for example after its TTL expired during a Redis outage.
                while True:
                    time.sleep(refresh)
                    lock.extend(ttl, replace_ttl=True)
            except utils.LockError:
                logger.warning("This worker lost the scheduler lock.")
            except RedisError:
                # The worker cannot know if it still holds the lock: it stops
                # scheduling to be safe.
                logger.exception("Cannot reach Redis to extend the scheduler lock.")
            finally:
                sched.pause()
                try:
                    lock.release()
                except (utils.LockError, RedisError):
                    pass
    finally:
        sched.shutdown(wait=False)
