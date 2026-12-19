import type { CalDavCalendar } from "../../../services/dav/types/caldav-service";

/**
 * Tell if the event modal must open as a view: the user opens an event of
 * a calendar that they can only read, so the server refuses each write
 * (save, delete and answer). Pass the hidden calendars too, because the
 * list of visible calendars can miss the calendar of the event.
 */
export const isReadOnlyEvent = (
  mode: "create" | "edit",
  calendarUrl: string | undefined,
  calendars: Pick<CalDavCalendar, "url" | "readOnly">[],
): boolean =>
  mode === "edit" &&
  !!calendarUrl &&
  calendars.some((calendar) => calendar.url === calendarUrl && calendar.readOnly);
