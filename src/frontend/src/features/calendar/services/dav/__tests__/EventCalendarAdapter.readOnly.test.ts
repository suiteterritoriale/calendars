import { describe, expect, it } from "vitest";
import type { IcsEvent } from "ts-ics";

import { EventCalendarAdapter } from "../EventCalendarAdapter";
import type { EventCalendarEvent } from "../types/event-calendar";

const icsEvent: IcsEvent = {
  uid: "uid-1",
  stamp: { date: new Date(Date.UTC(2026, 11, 1)) },
  start: { date: new Date(Date.UTC(2026, 11, 10, 10)) },
  end: { date: new Date(Date.UTC(2026, 11, 10, 11)) },
  summary: "Meeting",
};

// Same order as the grid: the options of the grid set eventStartEditable
// and eventDurationEditable to true, and win over `editable` of the event.
const canDrag = (e: EventCalendarEvent) => e.startEditable ?? true;
const canResize = (e: EventCalendarEvent) => e.durationEditable ?? true;

const eventFor = (readOnly?: boolean) =>
  new EventCalendarAdapter().icsEventToEventCalendarEvent(icsEvent, "/cal/", undefined, undefined, {
    readOnly,
  });

describe("editable events", () => {
  it("lets the user drag and resize an event of a writable calendar", () => {
    for (const event of [eventFor(), eventFor(false)]) {
      expect(canDrag(event)).toBe(true);
      expect(canResize(event)).toBe(true);
    }
  });

  it("blocks drag and resize for an event of a read-only calendar", () => {
    const event = eventFor(true);
    expect(canDrag(event)).toBe(false);
    expect(canResize(event)).toBe(false);
  });

  it("blocks drag and resize for each event of a read-only calendar", () => {
    const events = new EventCalendarAdapter().toEventCalendarEvents(
      [
        {
          url: "/cal/1.ics",
          etag: "1",
          calendarUrl: "/cal/",
          data: { version: "2.0", prodId: "test", events: [icsEvent] },
        },
      ],
      { readOnly: true },
    );
    expect(events.map((e) => [canDrag(e), canResize(e)])).toEqual([[false, false]]);
  });
});
