"""Contacts, the address book of La Suite (suiteterritoriale/contacts).

Calendars reads the address book of the user (people and groups) to suggest
attendees. It also tells Contacts whom the user invites, so that Contacts
ranks them higher.
"""

from core.services.contacts.client import (
    AddressBookEntry,
    ContactsClient,
    ContactsRequestError,
    ContactsUnavailableError,
    GroupTooLargeError,
    get_contacts_client,
    get_reporting_client,
    is_contacts_enabled,
    is_reporting_enabled,
)

__all__ = [
    "AddressBookEntry",
    "ContactsClient",
    "ContactsRequestError",
    "ContactsUnavailableError",
    "GroupTooLargeError",
    "get_contacts_client",
    "get_reporting_client",
    "is_contacts_enabled",
    "is_reporting_enabled",
]
