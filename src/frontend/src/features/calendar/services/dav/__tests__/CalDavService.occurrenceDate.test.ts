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

    await new CalDavService().addExdateToEvent(EVENT_URL, new Date(instant), "evt");

    expect(line("EXDATE")).toBe(`EXDATE${expected}`);
  });

  it.each(cases)("adds the override of a %s series", async (_, start, instant, expected) => {
    stored = seriesIcs(start);
    const master = parseIcs(stored).events![0];

    await new CalDavService().createOverrideInstance(EVENT_URL, master, new Date(instant));

    expect(line("RECURRENCE-ID")).toBe(`RECURRENCE-ID${expected}`);
  });
});

describe("CalDavService, last occurrence of a series", () => {
  const MONDAY = "2026-12-07T05:30:00Z";
  const WEDNESDAY = "2026-12-09T05:30:00Z";
  // Mondays and Wednesdays at 00:30 in New York, until 2026-12-13.
  const twoDays = seriesIcs(
    ";TZID=America/New_York:20261207T003000",
    "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261214T045959Z",
  );

  /** Delete `occurrence`. The server expands the series to `dates`. */
  const deleteOne = async (ics: string, occurrence: string, dates: string[]) => {
    stored = ics;
    const service = new CalDavService();
    const expand = vi
      .spyOn(service, "fetchOccurrenceDates")
      .mockResolvedValue({ success: true, data: dates.map((d) => new Date(d)) });
    const [added, removed] = [
      await service.addExdateToEvent(EVENT_URL, new Date(occurrence), "evt"),
      await service.deleteOverrideInstance(EVENT_URL, new Date(occurrence), "evt"),
    ];
    expect(added.success).toBe(true);
    expect(removed.success).toBe(true);
    const deletes = !!added.data?.shouldDeleteEntireEvent;
    expect(!!removed.data?.shouldDeleteEntireEvent).toBe(deletes);
    return { deletes, expand };
  };

  it("keeps a weekly series with another day in the week", async () => {
    const { deletes } = await deleteOne(twoDays, MONDAY, [MONDAY, WEDNESDAY]);

    expect(deletes).toBe(false);
    expect(line("EXDATE")).toBe("EXDATE;TZID=America/New_York:20261207T003000");
  });

  it("deletes the event when the server gives no other date", async () => {
    // For example, Wednesday is already deleted.
    const { deletes } = await deleteOne(twoDays, MONDAY, [MONDAY]);

    expect(deletes).toBe(true);
  });

  it("writes nothing when the server gives no date at all", async () => {
    stored = twoDays;
    const service = new CalDavService();
    vi.spyOn(service, "fetchOccurrenceDates").mockResolvedValue({ success: true, data: [] });
    const date = new Date(MONDAY);

    const results = [
      await service.addExdateToEvent(EVENT_URL, date, "evt"),
      await service.deleteOverrideInstance(EVENT_URL, date, "evt"),
    ];

    expect(results.map((r) => r.success)).toEqual([false, false]);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "GET"]);
  });

  it("keeps a monthly series that ends after a short month", async () => {
    const monthly = seriesIcs(":20270201T090000Z", "FREQ=MONTHLY;UNTIL=20270302T235959Z");
    const dates = ["2027-02-01T09:00:00Z", "2027-03-01T09:00:00Z"];

    expect((await deleteOne(monthly, dates[0], dates)).deletes).toBe(false);
  });

  it.each([
    // The next day has 23 hours, then 25 hours.
    ["20260307T090000", "20260308T130000Z", ["2026-03-07T14:00:00Z", "2026-03-08T13:00:00Z"]],
    ["20261031T013000", "20261101T061500Z", ["2026-10-31T05:30:00Z", "2026-11-01T05:30:00Z"]],
  ])("keeps a daily series over a DST change (%s)", async (start, until, dates) => {
    const daily = seriesIcs(`;TZID=America/New_York:${start}`, `FREQ=DAILY;UNTIL=${until}`);

    expect((await deleteOne(daily, dates[0], dates)).deletes).toBe(false);
  });

  it("keeps an override that moves out of the range", async () => {
    const moved = twoDays.replace(
      "END:VCALENDAR",
      [
        "BEGIN:VEVENT",
        "UID:evt",
        "DTSTAMP:20261101T000000Z",
        "RECURRENCE-ID;TZID=America/New_York:20261209T003000",
        "DTSTART:20270301T090000Z",
        "SUMMARY:Moved",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );

    expect((await deleteOne(moved, MONDAY, [MONDAY])).deletes).toBe(false);
  });

  it("expands a range that includes the new date of a moved occurrence", async () => {
    const moved = twoDays.replace(
      "END:VCALENDAR",
      [
        "BEGIN:VEVENT",
        "UID:evt",
        "DTSTAMP:20261101T000000Z",
        "RECURRENCE-ID;TZID=America/New_York:20261207T003000",
        "DTSTART:20270301T090000Z",
        "SUMMARY:Moved",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );

    const { deletes, expand } = await deleteOne(moved, MONDAY, [MONDAY]);

    expect(deletes).toBe(true);
    const { start, end } = expand.mock.lastCall![2];
    expect(start.getTime()).toBeLessThan(Date.parse(MONDAY));
    expect(end.getTime()).toBeGreaterThan(Date.parse("2027-03-01T09:00:00Z"));
  });

  it.each(["FREQ=MONTHLY;UNTIL=20260303T100000Z", "FREQ=DAILY;COUNT=1"])(
    "writes nothing for the last date of a rule with an RDATE (%s)",
    async (rule) => {
      const last = new Date("2026-01-31T09:00:00Z");
      const ics = seriesIcs(":20260131T090000Z", rule);
      stored = ics.replace("SUMMARY", "RDATE:20260401T090000Z\r\nSUMMARY");

      const result = await new CalDavService().addExdateToEvent(EVENT_URL, last, "evt");

      expect(result.success).toBe(false);
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
      expect((await deleteOne(ics, last.toISOString(), [last.toISOString()])).deletes).toBe(true);
    },
  );

  it.each(["UNTIL=20261214T045959Z", "COUNT=2"])(
    "deletes the event when the first date is already deleted (%s)",
    async (end) => {
      const rest = seriesIcs(
        ";TZID=America/New_York:20261207T003000",
        `FREQ=WEEKLY;BYDAY=MO,WE;${end}`,
      ).replace("SUMMARY", "EXDATE;TZID=America/New_York:20261207T003000\r\nSUMMARY");

      const { deletes, expand } = await deleteOne(rest, WEDNESDAY, [WEDNESDAY]);

      expect(deletes).toBe(true);
      expect(expand.mock.lastCall![2].start.getTime()).toBeLessThan(Date.parse(MONDAY));
    },
  );

  it("does not ask the server while the first date remains", async () => {
    const { deletes, expand } = await deleteOne(twoDays, WEDNESDAY, []);

    expect(deletes).toBe(false);
    expect(expand).not.toHaveBeenCalled();
  });

  it("expands only the start of a long series", async () => {
    const long = seriesIcs(":20261207T053000Z", "FREQ=DAILY;UNTIL=20281207T053000Z");

    const { deletes, expand } = await deleteOne(long, MONDAY, [MONDAY, "2026-12-08T05:30:00Z"]);

    expect(deletes).toBe(false);
    const ends = expand.mock.calls.map(([, , range]) => range.end.toISOString().slice(0, 4));
    expect(new Set(ends)).toEqual(new Set(["2027"]));
  });

  describe("a meeting on each 29 February, with the first one deleted", () => {
    const [second, third] = ["2028", "2032"].map((y) => `${y}-02-29T09:00:00Z`);
    const leap = seriesIcs(":20240229T090000Z", "FREQ=YEARLY;UNTIL=20330101T000000Z").replace(
      "SUMMARY",
      "EXDATE:20240229T090000Z\r\nSUMMARY",
    );
    /** Expand like the server: give the dates in the range. */
    const serviceWith = (...dates: string[]) => {
      stored = leap;
      const service = new CalDavService();
      vi.spyOn(service, "fetchOccurrenceDates").mockImplementation(async (_url, _uid, range) => ({
        success: true,
        data: dates.map((d) => new Date(d)).filter((d) => d >= range.start && d < range.end),
      }));
      return service;
    };
    const methods = () => fetchMock.mock.calls.map(([, init]) => init.method);

    it("deletes the event for this and future from the second one", async () => {
      const result = await serviceWith(second, third).truncateRecurringSeries(
        EVENT_URL,
        new Date(second),
        "evt",
      );

      expect(result.data?.shouldDeleteEntireEvent).toBe(true);
      expect(methods()).toEqual(["GET"]);
    });

    it("ends the series for this and future from the third one", async () => {
      const result = await serviceWith(second, third).truncateRecurringSeries(
        EVENT_URL,
        new Date(third),
        "evt",
      );

      expect(result.success).toBe(true);
      expect(methods()).toEqual(["GET", "PUT"]);
    });

    it.each([
      ["deletes the event", [second], true],
      ["keeps the event", [second, third], false],
    ])("%s for the second one only", async (_, dates, expected) => {
      const result = await serviceWith(...dates).addExdateToEvent(
        EVENT_URL,
        new Date(second),
        "evt",
      );

      expect(result.success).toBe(true);
      expect(!!result.data?.shouldDeleteEntireEvent).toBe(expected);
    });
  });

  it.each([
    ["a century after the first one", "19661231", "INTERVAL=60;COUNT=3", "19671231", "2086"],
    ["on the last day of the server", "20261231", "INTERVAL=7973;COUNT=2", "20271231", "9999"],
  ])("keeps a date that comes %s", async (_, start, rule, unrelated, later) => {
    // The rule gives no date in the year of the last EXDATE.
    const exdates = [...(start === "20261231" ? [] : [start]), unrelated];
    const rare = seriesIcs(`:${start}T090000Z`, `FREQ=YEARLY;${rule}`).replace(
      "SUMMARY",
      `${exdates.map((d) => `EXDATE:${d}T090000Z\r\n`).join("")}SUMMARY`,
    );
    const dates = ["2026", later].map((year) => new Date(`${year}-12-31T09:00:00Z`));
    stored = rare;
    const service = new CalDavService();
    vi.spyOn(service, "fetchOccurrenceDates").mockImplementation(async (_url, _uid, range) => ({
      success: true,
      data: dates.filter((d) => d >= range.start && d < range.end),
    }));

    const result = await service.addExdateToEvent(EVENT_URL, dates[0], "evt");

    expect(result.success).toBe(true);
    expect(!!result.data?.shouldDeleteEntireEvent).toBe(false);
    expect(putBody()).toContain("20261231T090000Z");
  });

  it("writes nothing when the server cannot expand the series", async () => {
    stored = twoDays;
    const service = new CalDavService();
    vi.spyOn(service, "fetchOccurrenceDates").mockResolvedValue({ success: false, status: 500 });

    const result = await service.addExdateToEvent(EVENT_URL, new Date(MONDAY), "evt");

    expect(result.success).toBe(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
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
