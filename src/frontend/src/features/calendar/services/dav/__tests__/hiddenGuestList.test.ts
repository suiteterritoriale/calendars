/**
 * The hidden guest list (X-JMAP-HIDE-ATTENDEES) survives a read and a
 * write of the event, also through the calendar view.
 */
import type { Mock } from "vitest";
import type { IcsEvent } from "ts-ics";

import { CalDavService } from "../CalDavService";
import { EventCalendarAdapter } from "../../event-calendar/EventCalendarAdapter";
import {
  generateIcs,
  hidesAttendees,
  parseIcs,
  savedHidesAttendees,
  withHiddenAttendees,
} from "../helpers/ics";

const EVENT_URL = "http://srv/cal/A/evt.ics";
const CAL_URL = "http://srv/cal/A/";

const ics = (...extra: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261101T000000Z",
    "DTSTART:20261201T090000Z",
    "DTEND:20261201T100000Z",
    "SUMMARY:Meeting",
    ...extra,
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:a@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:b@x.test",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const HIDDEN = "X-JMAP-HIDE-ATTENDEES:TRUE";

describe("hidden guest list in ICS", () => {
  it("reads the property", () => {
    expect(hidesAttendees(parseIcs(ics(HIDDEN)).events![0])).toBe(true);
    expect(hidesAttendees(parseIcs(ics("X-JMAP-HIDE-ATTENDEES:true")).events![0])).toBe(true);
    expect(hidesAttendees(parseIcs(ics("X-JMAP-HIDE-ATTENDEES:FALSE")).events![0])).toBe(false);
    expect(hidesAttendees(parseIcs(ics()).events![0])).toBe(false);
  });

  it("writes the property back", () => {
    expect(generateIcs(parseIcs(ics(HIDDEN)))).toContain(HIDDEN);
    expect(generateIcs(parseIcs(ics()))).not.toContain("X-JMAP-HIDE-ATTENDEES");
  });

  it("sets and clears the property", () => {
    const event = parseIcs(ics()).events![0];
    const hidden = withHiddenAttendees(event, true);
    expect(generateIcs({ ...parseIcs(ics()), events: [hidden] })).toContain(HIDDEN);
    const shown = withHiddenAttendees(hidden, false);
    expect(shown.nonStandard).toBeUndefined();
    expect(generateIcs({ ...parseIcs(ics()), events: [shown] })).not.toContain(
      "X-JMAP-HIDE-ATTENDEES",
    );
  });

  it("saves the choice of the user, else the stored setting", () => {
    const visible = parseIcs(ics()).events![0];
    const hidden = withHiddenAttendees(visible, true);

    // The user did not change the setting: the stored meeting decides.
    expect(savedHidesAttendees(visible, visible, [hidden])).toBe(true);
    expect(savedHidesAttendees(hidden, hidden, [visible])).toBe(false);
    // The user changed it: the form decides.
    expect(savedHidesAttendees(hidden, visible, [visible])).toBe(true);
    expect(savedHidesAttendees(visible, hidden, [hidden])).toBe(false);
  });

  it("keeps the property through the calendar view", () => {
    const adapter = new EventCalendarAdapter();
    const event = parseIcs(ics(HIDDEN)).events![0] as IcsEvent;
    const viewEvent = adapter.icsEventToEventCalendarEvent(event, CAL_URL);
    expect(hidesAttendees(adapter.toIcsEvent(viewEvent))).toBe(true);

    const visible = adapter.icsEventToEventCalendarEvent(parseIcs(ics()).events![0], CAL_URL);
    expect(hidesAttendees(adapter.toIcsEvent(visible))).toBe(false);
  });
});

describe("CalDavService keeps the hidden guest list", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: init?.method === "GET" ? 200 : 204,
      headers: new Headers({ etag: '"etag"' }),
      text: async () => (init?.method === "GET" ? ics(HIDDEN) : ""),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("writes the property on an update of another field", async () => {
    const svc = new CalDavService();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (svc as any)._calendars.set(CAL_URL, { url: CAL_URL });
    const fetched = await svc.fetchEvent(EVENT_URL);
    const event = fetched.data!.data.events![0];

    await svc.updateEvent({
      eventUrl: EVENT_URL,
      event: { ...event, summary: "Renamed" },
      etag: fetched.data!.etag,
    });

    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put?.[1]?.body as string).toContain(HIDDEN);
  });
});

/** A daily meeting with an override of its second occurrence. */
const series = (masterLines: string[], overrideLines: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261101T000000Z",
    "DTSTART:20261201T090000Z",
    "DTEND:20261201T100000Z",
    "RRULE:FREQ=DAILY;COUNT=3",
    "SUMMARY:Daily",
    ...masterLines,
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:a@x.test",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261101T000000Z",
    "RECURRENCE-ID:20261202T090000Z",
    "DTSTART:20261202T140000Z",
    "DTEND:20261202T150000Z",
    "SUMMARY:Daily",
    ...overrideLines,
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:a@x.test",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const countHidden = (body: string) => body.split(HIDDEN).length - 1;

describe("the setting applies to the whole meeting", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: Mock;
  let stored: string;

  beforeEach(() => {
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: init?.method === "GET" ? 200 : 204,
      headers: new Headers({ etag: '"etag"' }),
      text: async () => (init?.method === "GET" ? stored : ""),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const service = () => {
    const svc = new CalDavService();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (svc as any)._calendars.set(CAL_URL, { url: CAL_URL });
    return svc;
  };

  const putBody = () =>
    fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body as string;

  it("shows every occurrence as hidden when one VEVENT hides the list", () => {
    stored = series([HIDDEN], []);
    const events = new EventCalendarAdapter().toEventCalendarEvents([
      { url: EVENT_URL, calendarUrl: CAL_URL, etag: "e", data: parseIcs(stored) },
    ]);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.extendedProps?.hideAttendees).toBe(true);
    }
  });

  it("takes the setting of the meeting from its stored VEVENTs", () => {
    // The window shows only the override, without the setting of the master.
    const meeting = parseIcs(series([HIDDEN], [])).events!;
    const shown = withHiddenAttendees(meeting[1], false);
    const toEvents = (storedEvents?: Map<string, IcsEvent[]>) =>
      new EventCalendarAdapter().toEventCalendarEvents(
        [{ url: EVENT_URL, calendarUrl: CAL_URL, etag: "e", data: { events: [shown] } as never }],
        { storedEvents },
      );

    const [windowOnly] = toEvents();
    expect(windowOnly.extendedProps?.hideAttendees).toBeUndefined();

    const adapter = new EventCalendarAdapter();
    const [event] = toEvents(new Map([[EVENT_URL, meeting]]));
    expect(event.extendedProps?.hideAttendees).toBe(true);
    expect(hidesAttendees(adapter.toIcsEvent(event))).toBe(true);
  });

  it("shows the list again on every VEVENT from the edit of an occurrence", async () => {
    stored = series([HIDDEN], [HIDDEN]);
    const svc = service();
    const occurrence = parseIcs(stored).events![1];

    await svc.createOverrideInstance(
      EVENT_URL,
      withHiddenAttendees(occurrence, false),
      new Date("2026-12-03T09:00:00Z"),
    );

    expect(countHidden(putBody())).toBe(0);
  });

  it("hides the list on every VEVENT from the edit of the series", async () => {
    stored = series([], []);
    const svc = service();
    const fetched = await svc.fetchEvent(EVENT_URL);
    const master = fetched.data!.data.events!.find((e) => !e.recurrenceId)!;

    await svc.updateEvent({ eventUrl: EVENT_URL, event: withHiddenAttendees(master, true) });

    expect(countHidden(putBody())).toBe(2);
  });

  it("shows the list again on every VEVENT from the edit of the series", async () => {
    stored = series([HIDDEN], [HIDDEN]);
    const svc = service();
    const fetched = await svc.fetchEvent(EVENT_URL);
    const master = fetched.data!.data.events!.find((e) => !e.recurrenceId)!;

    await svc.updateEvent({ eventUrl: EVENT_URL, event: withHiddenAttendees(master, false) });

    expect(countHidden(putBody())).toBe(0);
  });

  it("gives the overrides of a new series the setting of its master", async () => {
    const [master, override] = parseIcs(series([], [])).events!;
    const svc = service();

    await svc.createEvent({
      calendarUrl: CAL_URL,
      event: withHiddenAttendees(master, true),
      overrides: [override],
    });

    expect(countHidden(putBody())).toBe(2);
  });

  it("keeps the setting of a deleted override on the rest of the meeting", async () => {
    stored = series([], [HIDDEN]);

    await service().deleteOverrideInstance(
      EVENT_URL,
      new Date("2026-12-02T09:00:00Z"),
      "evt",
      '"etag"',
    );

    expect(putBody()).not.toContain("RECURRENCE-ID");
    expect(countHidden(putBody())).toBe(1);
  });

  it("keeps the setting of a removed override when the series ends earlier", async () => {
    stored = series([], [HIDDEN]);

    await service().truncateRecurringSeries(
      EVENT_URL,
      new Date("2026-12-02T09:00:00Z"),
      "evt",
      '"etag"',
    );

    expect(putBody()).not.toContain("RECURRENCE-ID");
    expect(countHidden(putBody())).toBe(1);
  });

  it("keeps a visible meeting visible when an override goes away", async () => {
    stored = series([], []);

    await service().truncateRecurringSeries(EVENT_URL, new Date("2026-12-02T09:00:00Z"), "evt");

    expect(countHidden(putBody())).toBe(0);
  });

  it("writes only the setting on every VEVENT, with the ETag", async () => {
    stored = series([], []);

    const result = await service().setMeetingHidesAttendees(EVENT_URL, "evt", true, '"v1"');

    expect(result).toEqual({ success: true, data: { etag: '"etag"' } });
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(put[1].headers).toMatchObject({ "If-Match": '"v1"' });
    expect(countHidden(putBody())).toBe(2);
    expect(putBody().replaceAll(`${HIDDEN}\r\n`, "")).toBe(generateIcs(parseIcs(stored)));
  });

  it("keeps the setting of the meeting in the answer to an occurrence", async () => {
    const events = parseIcs(series([HIDDEN], [])).events!;
    const svc = service();
    vi.spyOn(svc, "fetchEvent").mockResolvedValue({
      success: true,
      data: { data: { events }, etag: "etag-1" },
    } as never);
    vi.spyOn(svc, "fetchOccurrenceDates").mockResolvedValue({
      success: true,
      data: [events[1].recurrenceId!.value.date],
    });
    const write = vi.spyOn(svc, "createOverrideInstance").mockResolvedValue({ success: true });

    await svc.respondToInvitation(EVENT_URL, {
      uid: "evt",
      attendeeEmail: "a@x.test",
      partstat: "ACCEPTED",
      occurrence: events[1].recurrenceId!.value.date,
    });

    expect(write).toHaveBeenCalledOnce();
    expect(hidesAttendees(write.mock.calls[0][1])).toBe(true);
  });
});
