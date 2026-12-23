import type { IcsAttendee, IcsClassType } from "ts-ics";

import type { CalDavSharee } from "@/features/calendar/services/dav/types/caldav-service";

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
