"""What Calendars reports to Contacts, from a worker."""

import logging

from core.services.contacts.client import (
    ContactsRequestError,
    ContactsUnavailableError,
    get_reporting_client,
    is_reporting_enabled,
)
from core.task_utils import register_task

logger = logging.getLogger(__name__)


# A report changes the ranks of the contacts. It can also add an unknown
# address to the other contacts of the user, which Contacts collects.
# Reports have their own queue: a worker for this queue only keeps a slow
# Contacts from holding the invitations. A failed report is not tried again. A report older than one
# hour is dropped.
@register_task(
    queue="contacts",
    max_retries=0,
    max_age=60 * 60 * 1000,
    store_results=False,
)
def report_invitation_task(organizer_email: str, items: list[dict[str, str]]) -> None:
    """Tell Contacts that the organizer invited *items* to an event."""
    try:
        get_reporting_client(organizer_email).report_invited(items)
    except ContactsUnavailableError:
        # The client logs why.
        return
    except ContactsRequestError as error:
        logger.warning(
            "Contacts refused an invitation report: HTTP %s", error.status_code
        )


def queue_invitation_report(organizer_email: str, items: list[dict[str, str]]) -> None:
    """Queue the report of an invitation, when Calendars reports to Contacts.

    A failure is logged, not raised: what is reported already happened.
    """
    if not is_reporting_enabled():
        return
    try:
        report_invitation_task.send(organizer_email, items)
    except Exception:  # pylint: disable=broad-exception-caught
        logger.exception("Failed to queue an invitation report")
