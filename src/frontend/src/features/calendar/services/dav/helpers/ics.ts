/**
 * Parse and generate the ICS of events with the extensions of the app.
 *
 * Without these options, ts-ics drops the X- properties. With them, it
 * keeps the other X- properties under a key made from their name.
 */
import { convertIcsCalendar, generateIcsCalendar, type IcsCalendar, type IcsEvent } from "ts-ics";

/** VEVENT property that hides the guest list from the guests. */
export const HIDE_ATTENDEES_PROPERTY = "X-JMAP-HIDE-ATTENDEES";

const parseOptions = {
  nonStandard: {
    hideAttendees: {
      name: HIDE_ATTENDEES_PROPERTY,
      convert: (line: { value: string }) => line.value.trim().toUpperCase() === "TRUE",
    },
  },
} as const;

const generateOptions = {
  nonStandard: {
    hideAttendees: {
      name: HIDE_ATTENDEES_PROPERTY,
      generate: (hidden: boolean | undefined) => (hidden ? { value: "TRUE" } : undefined),
    },
  },
} as const;

export const parseIcs = (ics: string): IcsCalendar =>
  convertIcsCalendar(undefined, ics, parseOptions);

export const generateIcs = (calendar: IcsCalendar): string =>
  generateIcsCalendar(calendar, generateOptions);

/** Tell if an event has an RDATE, which ts-ics drops. A VTIMEZONE can have one too. */
export const hasRdate = (ics: string): boolean =>
  /^RDATE[;:]/im.test(ics.replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/gi, ""));

/** Tell if the event hides its guest list from the guests. */
export const hidesAttendees = (event: Partial<IcsEvent> | null | undefined): boolean =>
  event?.nonStandard?.hideAttendees === true;

/** Return the event with the guest list hidden or shown. */
export const withHiddenAttendees = (event: IcsEvent, hidden: boolean): IcsEvent => {
  const { hideAttendees: _previous, ...others } = event.nonStandard ?? {};
  const nonStandard = hidden ? { ...others, hideAttendees: true } : others;
  return {
    ...event,
    nonStandard: Object.keys(nonStandard).length ? nonStandard : undefined,
  };
};

/**
 * Tell if the meeting hides its guest list. The server hides it when any
 * VEVENT of the meeting has the property.
 */
export const meetingHidesAttendees = (events: IcsEvent[] | undefined, uid: string): boolean =>
  !!events?.some((e) => e.uid === uid && hidesAttendees(e));

/**
 * Tell if a save of `edited` hides the guest list. The edited event
 * decides when the user changed the setting since the form opened on
 * `opened`. Else the stored events decide: another edit can change the
 * setting while the form is open.
 */
export const savedHidesAttendees = (
  edited: IcsEvent,
  opened: Partial<IcsEvent> | null | undefined,
  stored: IcsEvent[],
): boolean =>
  hidesAttendees(edited) !== hidesAttendees(opened)
    ? hidesAttendees(edited)
    : meetingHidesAttendees(stored, edited.uid);

/** Give every VEVENT of the meeting `uid` the setting `hidden`. */
export const withMeetingHiddenAttendees = (
  events: IcsEvent[],
  uid: string,
  hidden: boolean,
): IcsEvent[] => events.map((e) => (e.uid === uid ? withHiddenAttendees(e, hidden) : e));
