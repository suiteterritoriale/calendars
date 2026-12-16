import type { IcsClassType, IcsEvent } from "ts-ics";

/**
 * Give the CLASS of a VEVENT. An override without CLASS takes the CLASS
 * of its master, and an event without CLASS is public (RFC 5545), as in
 * SharedCalendarPrivacyPlugin.
 */
const effectiveClass = (event: IcsEvent, events: IcsEvent[]): IcsClassType => {
  if (event.class) return event.class;
  if (!event.recurrenceId) return "PUBLIC";
  return events.find((e) => e.uid === event.uid && !e.recurrenceId)?.class ?? "PUBLIC";
};

/**
 * Tell if another VEVENT of the meeting is public while `event` is not.
 * An edit of the series keeps the CLASS of such an occurrence, so
 * read-only sharees still see its details.
 */
export const isPublicElsewhere = (events: IcsEvent[], event: IcsEvent): boolean =>
  effectiveClass(event, events) !== "PUBLIC" &&
  events.some((e) => e !== event && e.uid === event.uid && effectiveClass(e, events) === "PUBLIC");
