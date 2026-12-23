import type { IcsAttendee, IcsEvent } from "ts-ics";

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
