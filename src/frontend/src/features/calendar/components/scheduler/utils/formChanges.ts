import type { IcsAlarm, IcsRecurrenceRule } from "ts-ics";
import type { AttachmentMeta } from "../types";

/** The values of the event form that the user can change. */
export interface EventFormValues {
  title: string;
  description: string;
  location: string;
  startDateTime: string;
  endDateTime: string;
  isAllDay: boolean;
  calendarUrl: string;
  /** The people and the resources: a resource is an attendee of the event. */
  attendees: { email?: string; partstat?: string; role?: string }[];
  recurrence: IcsRecurrenceRule | undefined;
  alarms: IcsAlarm[];
  videoConferenceUrl: string;
  attachments: AttachmentMeta[];
  status: string;
  visibility: string;
  availability: string;
  hideAttendees: boolean;
}

// Gives the same rule for the same recurrence. The editor writes the keys
// in another order than the parser, and adds defaults: an interval of 1
// and empty lists. The lists of a rule, such as its weekdays, are sets:
// their order does not count. A weekday that the user unselects and
// selects again goes to the end of the list.
const normalizeRecurrence = (recurrence: IcsRecurrenceRule | undefined) =>
  recurrence &&
  Object.fromEntries(
    Object.entries({ ...recurrence, interval: recurrence.interval ?? 1 })
      .filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length))
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map((item) => JSON.stringify(item)).sort() : value,
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

/**
 * Gives the same key for the same values, so that the form can tell
 * whether the user changed the event. The order of the attendees and the
 * case of their addresses do not count. The answer and the role of an
 * attendee count: an attendee that the user removes and adds again has to
 * answer again, as a required one. A save always writes the resources, at
 * `resourceEmails`, as NON-PARTICIPANT: their role does not count.
 */
export const formValuesKey = (
  values: EventFormValues,
  resourceEmails: ReadonlySet<string> = new Set(),
): string =>
  JSON.stringify([
    values.title,
    values.description,
    values.location,
    values.startDateTime,
    values.endDateTime,
    values.isAllDay,
    values.calendarUrl,
    [
      ...new Set(
        values.attendees.flatMap((attendee) => {
          if (!attendee.email) return [];
          const email = attendee.email.toLowerCase();
          const answer = attendee.partstat ?? "NEEDS-ACTION";
          const role = resourceEmails.has(email) ? "" : (attendee.role ?? "REQ-PARTICIPANT");
          return [`${email} ${answer} ${role}`];
        }),
      ),
    ].sort(),
    normalizeRecurrence(values.recurrence) ?? null,
    values.alarms,
    values.videoConferenceUrl,
    values.attachments,
    values.status,
    values.visibility,
    values.availability,
    values.hideAttendees,
  ]);
