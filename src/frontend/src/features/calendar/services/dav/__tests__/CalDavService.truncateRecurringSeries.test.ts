/**
 * CalDavService.truncateRecurringSeries ends a series before a date.
 */
import type { Mock } from "vitest";
import { CalDavService } from "../CalDavService";

const EVENT_URL = "http://srv/cal/A/evt.ics";

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//EN",
  "BEGIN:VEVENT",
  "UID:evt",
  "DTSTAMP:20261101T000000Z",
  "DTSTART:20261201T090000Z",
  "DTEND:20261201T100000Z",
  "RRULE:FREQ=WEEKLY",
  "SEQUENCE:2",
  "SUMMARY:Weekly",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

describe("CalDavService.truncateRecurringSeries", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: Mock;
  let stored: string;

  beforeEach(() => {
    stored = ICS;
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: init?.method === "GET" ? 200 : 204,
      headers: new Headers(),
      text: async () => (init?.method === "GET" ? stored : ""),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("increments the SEQUENCE of the master", async () => {
    const result = await new CalDavService().truncateRecurringSeries(
      EVENT_URL,
      new Date(Date.UTC(2026, 11, 15, 9)),
      "evt",
    );

    expect(result.success).toBe(true);
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    const body = put?.[1]?.body as string;
    expect(body).toMatch(/^SEQUENCE:3$/m);
    expect(body).toMatch(/^RRULE:.*UNTIL=/m);
  });

  it("ends the day before in the timezone of the series", async () => {
    // 20:00 in New York is the next day in UTC and in Paris.
    stored = ICS.replace(
      "DTSTART:20261201T090000Z",
      "DTSTART;TZID=America/New_York:20261201T200000",
    )
      .replace("DTEND:20261201T100000Z", "DTEND;TZID=America/New_York:20261201T210000")
      .replace("FREQ=WEEKLY", "FREQ=DAILY");

    await new CalDavService().truncateRecurringSeries(
      EVENT_URL,
      new Date("2026-12-16T01:00:00Z"),
      "evt",
    );

    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    // 2026-12-14 at 23:59:59 in New York.
    expect(put?.[1]?.body).toMatch(/^RRULE:FREQ=DAILY;UNTIL=20261215T045959Z$/m);
  });

  it("ends before the cutoff when the clock change skips the end of the day", async () => {
    // In Nuuk, 2026-03-28 goes from 22:59:59 to midnight.
    stored = ICS.replace("DTSTART:20261201T090000Z", "DTSTART;TZID=America/Nuuk:20260320T003000")
      .replace("DTEND:20261201T100000Z", "DTEND;TZID=America/Nuuk:20260320T010000")
      .replace("FREQ=WEEKLY", "FREQ=DAILY");

    await new CalDavService().truncateRecurringSeries(
      EVENT_URL,
      new Date("2026-03-29T01:30:00Z"),
      "evt",
    );

    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put?.[1]?.body).toMatch(/^RRULE:FREQ=DAILY;UNTIL=20260329T005959Z$/m);
  });
});
