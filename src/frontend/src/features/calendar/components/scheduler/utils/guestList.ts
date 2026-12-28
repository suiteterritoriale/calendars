import type { IcsAttendee, IcsClassType, IcsEvent } from "ts-ics";

import type { CalDavSharee } from "@/features/calendar/services/dav/types/caldav-service";

const VISIBLE_CUTYPES = new Set(["ROOM", "RESOURCE"]);

/** The guests of the event that a hidden guest list hides from each other. */
const hideableGuests = (event: Partial<IcsEvent> | null | undefined): IcsAttendee[] => {
  const organizer = event?.organizer?.email?.toLowerCase();
  return (event?.attendees ?? []).filter(
    (a) =>
      a.email.toLowerCase() !== organizer && !VISIBLE_CUTYPES.has(a.cutype?.toUpperCase() ?? ""),
  );
};

/**
 * Tell if the invitations of the event showed guests to other guests: the
 * event has at least 2 guests besides the organizer, the rooms and the
 * resources.
 */
export const showsGuestsToEachOther = (event: Partial<IcsEvent> | null | undefined): boolean =>
  hideableGuests(event).length > 1;

/**
 * Tell if the event lists, as guests, only addresses of the user: the
 * copy of a guest of a meeting that hides its guest list. A sharee who
 * sees the whole list gets false.
 */
export const listsOnlyTheUser = (
  event: Partial<IcsEvent> | null | undefined,
  addresses: string[],
): boolean => {
  const own = new Set(addresses.map((a) => a.toLowerCase()));
  const guests = hideableGuests(event);
  return guests.length > 0 && guests.every((a) => own.has(a.email.toLowerCase()));
};

/** Email of a sharee, from a mailto: href or a principal URL. */
const shareeEmail = (href: string): string => {
  const segment =
    href
      .replace(/^mailto:/i, "")
      .replace(/\/$/, "")
      .split("/")
      .pop() ?? "";
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
};

/**
 * Tell if the sharee sees the details of an event with this visibility. A
 * read-only sharee sees only a public event. A freebusy sharee never does.
 * See SharedCalendarPrivacyPlugin.
 */
const seesDetails = (sharee: CalDavSharee, visibility: IcsClassType): boolean => {
  if (sharee.privilege === "freebusy") return false;
  if (sharee.privilege === "read") return visibility === "PUBLIC";
  return true;
};

/**
 * The guests who can view the calendar with the details of the event.
 * They see the guest list in the calendar, even when the invitations hide
 * it.
 */
export const guestsWhoCanView = (
  attendees: IcsAttendee[],
  sharees: CalDavSharee[] = [],
  visibility: IcsClassType = "PUBLIC",
): IcsAttendee[] => {
  const viewers = new Set(
    sharees
      .filter((s) => s.status !== "declined" && seesDetails(s, visibility))
      .map((s) => shareeEmail(s.href)),
  );
  return attendees.filter((a) => viewers.has(a.email.toLowerCase()));
};
