/**
 * The date that CalDavService writes for one occurrence. The callers give
 * an instant. The ICS has the format of the series.
 */
import type { Mock } from "vitest";
import type { IcsEvent } from "ts-ics";
import { CalDavService } from "../CalDavService";
import { parseIcs } from "../helpers/ics";

const EVENT_URL = "http://srv/cal/A/evt.ics";
const CAL_URL = "http://srv/cal/A/";

const seriesIcs = (start: string, rule = "FREQ=DAILY") =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261101T000000Z",
    `DTSTART${start}`,
    `RRULE:${rule}`,
    "SUMMARY:Daily",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

let stored: string;
let fetchMock: Mock;

beforeEach(() => {
  fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, init) =>
      init?.method === "GET" ? new Response(stored) : new Response(null, { status: 204 }),
    ) as unknown as Mock;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const putBody = (): string =>
  fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")![1].body;
const line = (name: string) =>
  putBody()
    .split("\r\n")
    .find((l) => l.startsWith(name))
    ?.replace(";VALUE=DATE-TIME", "");

describe("CalDavService, date of one occurrence", () => {
  const cases = [
    ["UTC", ":20261201T080000Z", "2026-12-10T08:00:00Z", ":20261210T080000Z"],
    [
      "TZID",
      ";TZID=America/New_York:20261201T200000",
      "2026-12-11T01:00:00Z",
      ";TZID=America/New_York:20261210T200000",
    ],
    ["all-day", ";VALUE=DATE:20261201", "2026-12-10T00:00:00Z", ";VALUE=DATE:20261210"],
  ];

  it.each(cases)("adds the EXDATE of a %s series", async (_, start, instant, expected) => {
    stored = seriesIcs(start);

    await new CalDavService().addExdateToEvent(EVENT_URL, new Date(instant));

    expect(line("EXDATE")).toBe(`EXDATE${expected}`);
  });

  it.each(cases)("adds the override of a %s series", async (_, start, instant, expected) => {
    stored = seriesIcs(start);
    const master = parseIcs(stored).events![0];

    await new CalDavService().createOverrideInstance(EVENT_URL, master, new Date(instant));

    expect(line("RECURRENCE-ID")).toBe(`RECURRENCE-ID${expected}`);
  });

  it("deletes the event with its last occurrence", async () => {
    stored = seriesIcs(":20261201T080000Z", "FREQ=DAILY;UNTIL=20261201T235959Z");

    const result = await new CalDavService().addExdateToEvent(
      EVENT_URL,
      new Date("2026-12-01T08:00:00Z"),
    );

    expect(result.data?.shouldDeleteEntireEvent).toBe(true);
  });
});

describe("CalDavService, last occurrence over a DST change", () => {
  // Daily at 09:00 in New York from 2026-03-07. The next day has 23 hours.
  const start = ";TZID=America/New_York:20260307T090000";
  const first = new Date("2026-03-07T14:00:00Z");

  it.each([
    ["20260308T130000Z", false],
    ["20260308T125959Z", true],
  ])("with UNTIL=%s, deletes the event: %s", async (until, deletes) => {
    stored = seriesIcs(start, `FREQ=DAILY;UNTIL=${until}`);

    const result = await new CalDavService().addExdateToEvent(EVENT_URL, first);

    expect(!!result.data?.shouldDeleteEntireEvent).toBe(deletes);
  });
});

describe("CalDavService.updateEvent in the repeated hour", () => {
  // The second 01:30 in New York on 2026-11-01.
  const wall = new Date("2026-11-01T01:30:00Z");
  const edit = {
    type: "DATE-TIME" as const,
    date: wall,
    local: { date: wall, timezone: "America/New_York", tzoffset: "-0500" },
  };

  it("keeps the instant and the answers of a simple UTC event", async () => {
    stored = seriesIcs(":20261101T063000Z").replace(
      "RRULE:FREQ=DAILY",
      "DTEND:20261101T064500Z\r\nORGANIZER:mailto:org@x.test\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
    );
    const service = new CalDavService();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (service as any)._calendars.set(CAL_URL, { url: CAL_URL });
    const event = (await service.fetchEvent(EVENT_URL)).data!.data.events![0];
    const end = new Date("2026-11-01T01:45:00Z");

    await service.updateEvent({
      eventUrl: EVENT_URL,
      event: {
        ...event,
        summary: "New title",
        start: edit,
        end: { ...edit, date: end, local: { ...edit.local, date: end } },
      } as IcsEvent,
    });

    expect(line("DTSTART")).toBe("DTSTART:20261101T063000Z");
    expect(line("DTEND")).toBe("DTEND:20261101T064500Z");
    expect(putBody()).toContain("PARTSTAT=ACCEPTED");
  });

  it.each([
    [
      "keeps the TZID with the same times",
      "013000",
      "DTSTART;TZID=America/New_York:20261101T013000",
    ],
    ["uses UTC after a move into the hour", "003000", "DTSTART:20261101T063000Z"],
  ])("%s", async (_, time, expected) => {
    stored = seriesIcs(`;TZID=America/New_York:20261101T${time}`).replace(
      "RRULE:FREQ=DAILY\r\n",
      "",
    );
    const service = new CalDavService();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (service as any)._calendars.set(CAL_URL, { url: CAL_URL });
    const event = (await service.fetchEvent(EVENT_URL)).data!.data.events![0];

    await service.updateEvent({ eventUrl: EVENT_URL, event: { ...event, start: edit } });

    expect(
      putBody()
        .split("\r\n")
        .map((l) => l.replace(";VALUE=DATE-TIME", "")),
    ).toContain(expected);
  });
});
