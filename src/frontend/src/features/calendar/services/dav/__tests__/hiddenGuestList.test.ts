/**
 * The hidden guest list (X-JMAP-HIDE-ATTENDEES) survives a read and a
 * write of the event, also through the calendar view.
 */
import type { Mock } from "vitest";
import type { IcsEvent } from "ts-ics";

import { CalDavService } from "../CalDavService";
import { EventCalendarAdapter } from "../EventCalendarAdapter";
import { generateIcs, hidesAttendees, parseIcs, withHiddenAttendees } from "../helpers/ics";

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

  it("marks the private occurrences of a meeting with a public occurrence", () => {
    const toEvents = (ics: string) =>
      new EventCalendarAdapter().toEventCalendarEvents([
        { url: EVENT_URL, calendarUrl: CAL_URL, etag: "e", data: parseIcs(ics) },
      ]);
    const marked = (ics: string) =>
      toEvents(ics).map((e) => !!e.extendedProps?.publicInOtherOccurrences);

    // The master, then the override.
    expect(marked(series(["CLASS:PRIVATE"], ["CLASS:PUBLIC"]))).toEqual([true, false]);
    expect(marked(series(["CLASS:PUBLIC"], ["CLASS:CONFIDENTIAL"]))).toEqual([false, true]);
    // The override takes the CLASS of its master.
    expect(marked(series(["CLASS:PRIVATE"], []))).toEqual([false, false]);
    expect(marked(series([], []))).toEqual([false, false]);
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
