import { act } from "react";
import type { IcsDateObject } from "ts-ics";
import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useEventForm } from "../useEventForm";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.hoisted(() => vi.stubEnv("TZ", "Europe/Paris"));
vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const calendarUrl = "http://srv/cal/A/";
const eventUrl = calendarUrl + "team.ics";
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.unstubAllEnvs());

/** Exercise the form, scheduler and DAV service. Check the request sent to a stub HTTP server. */
function open(
  times: readonly string[],
  recurring = true,
  dayOffset = 0,
  {
    rule = "FREQ=DAILY",
    shown,
    override = [],
    occurrence,
  }: {
    rule?: string;
    shown?: readonly [string, string];
    override?: readonly string[];
    occurrence?: string;
  } = {},
) {
  const file = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:team",
    "DTSTAMP:20261001T000000Z",
    ...times,
    ...(recurring ? [`RRULE:${rule}`] : []),
    "SUMMARY:Meeting",
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
    "END:VEVENT",
    ...(override.length > 0
      ? ["BEGIN:VEVENT", "UID:team", "DTSTAMP:20261001T000000Z", ...override, "END:VEVENT"]
      : []),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const [stored] = parseIcs(file).events!;
  // The grid supplies the clock readings of the selected occurrence.
  const event = structuredClone(stored);
  if (event.start.local) event.start.date = event.start.local.date;
  if (event.end?.local) event.end.date = event.end.local.date;
  for (const value of [event.start, event.end]) {
    if (value) value.date.setUTCDate(value.date.getUTCDate() + dayOffset);
  }
  const at = (date: string): IcsDateObject => ({
    type: "DATE-TIME",
    date: new Date(date),
    local: { date: new Date(date), timezone: "Europe/Paris", tzoffset: "+0000" },
  });
  if (shown) Object.assign(event, { start: at(shown[0]), end: at(shown[1]) });
  if (occurrence) event.recurrenceId = { value: at(occurrence) };
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "PUT") writes.push(String(init.body));
    return new Response(init.method === "GET" ? file : null, { headers: { etag: '"version"' } });
  });
  const adapter = new EventCalendarAdapter();
  const caldavService = new CalDavService();
  caldavService["_calendars"].set(calendarUrl, {
    url: calendarUrl,
    displayName: "Calendar",
    includeInAvailability: true,
  });
  const form = renderHook(() =>
    useEventForm({
      event,
      adapter,
      calendarUrl,
      mode: "edit",
      organizer: stored.organizer,
    }),
  );
  const handlers = renderHook(() =>
    useSchedulerHandlers({
      adapter,
      caldavService,
      calendarUrl,
      calendarRef: { current: null },
      setModalState: vi.fn(),
      modalState: { isOpen: true, mode: "edit", event, calendarUrl, eventUrl, etag: '"version"' },
    }),
  );
  const save = async () => {
    await act(() =>
      handlers.current.handleModalSave(
        form.current.toIcsEvent(),
        calendarUrl,
        recurring ? "all" : undefined,
        form.current.shownTimes,
      ),
    );
    expect(writes).toHaveLength(1);
    return parseIcs(writes[0]).events![0];
  };
  return { event, form, stored, save, writes };
}

const paris = [
  "DTSTART;TZID=Europe/Paris:20261207T003000",
  "DTEND;TZID=Europe/Paris:20261207T010000",
];
describe("saving a title without rescheduling (#259)", () => {
  it.each([
    ["Paris after midnight", paris, true],
    [
      "New York in the evening",
      [
        "DTSTART;TZID=America/New_York:20261207T200000",
        "DTEND;TZID=America/New_York:20261207T210000",
      ],
      true,
    ],
    [
      "a single meeting in another zone",
      ["DTSTART;TZID=Asia/Tokyo:20261207T080000", "DTEND;TZID=Asia/Tokyo:20261207T090000"],
      false,
    ],
    ["an all-day event", ["DTSTART;VALUE=DATE:20261207", "DTEND;VALUE=DATE:20261209"], false],
    ["a UTC series", ["DTSTART:20261025T013000Z", "DTEND:20261025T023000Z"], true],
    [
      "a meeting with a duration",
      ["DTSTART;TZID=Europe/Paris:20261207T003000", "DURATION:PT30M"],
      true,
    ],
  ] as const)("preserves the schedule and reply for %s", async (_name, times, recurring) => {
    const { form, stored, save } = open(times, recurring);
    act(() => form.current.setTitle("New title"));
    const saved = await save();
    expect(saved.summary).toBe("New title");
    expect(saved.start).toEqual(stored.start);
    expect(saved.end).toEqual(stored.end);
    expect(saved.duration).toEqual(stored.duration);
    expect(saved.attendees?.[0].partstat).toBe("ACCEPTED");
  });

  it("keeps the first date when the organizer opens a later meeting", async () => {
    const { form, save, stored } = open(paris, true, 7);
    expect(form.current.startDateTime).toBe("2026-12-14T00:30");
    act(() => form.current.setTitle("New title"));
    expect((await save()).start).toEqual(stored.start);
  });

  it("does not substitute the displayed time when the stored schedule is unavailable", async () => {
    const { form, save, writes } = open(paris);
    act(() => form.current.setTitle("New title"));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") writes.push(String(init.body));
      return new Response(null, { status: 404 });
    });
    await expect(save()).rejects.toThrow();
    expect(writes).toHaveLength(0);
  });

  it.each([
    ["series", true],
    ["single event", false],
  ])("stops if the resource no longer contains the %s", async (_name, recurring) => {
    const { form, save, writes } = open(paris, recurring);
    act(() => form.current.setTitle("New title"));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") writes.push(String(init.body));
      return new Response(
        [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//test//EN",
          "BEGIN:VEVENT",
          "UID:another",
          "DTSTAMP:20261001T000000Z",
          ...paris,
          "END:VEVENT",
          "END:VCALENDAR",
          "",
        ].join("\r\n"),
      );
    });
    await expect(save()).rejects.toThrow("Source event not found");
    expect(writes).toHaveLength(0);
  });

  it("keeps the date of the selected meeting when the series stops repeating", async () => {
    const { form, save } = open(paris, true, 7);
    act(() => form.current.setRecurrence(undefined));
    const saved = await save();
    expect(saved.recurrenceRule).toBeUndefined();
    expect(saved.start.local?.date).toEqual(new Date("2026-12-14T00:30:00Z"));
  });

  it("applies a real time change and resets the guest response", async () => {
    const { form, save } = open(paris, false);
    act(() => {
      form.current.setStartDateTime("2026-12-07T10:00");
      form.current.setEndDateTime("2026-12-07T10:30");
    });
    const saved = await save();
    expect(saved.start.local?.date.getUTCHours()).toBe(10);
    expect(saved.attendees?.[0].partstat).toBe("NEEDS-ACTION");
  });

  it("writes nothing when a single event with new times cannot be read", async () => {
    const { form, save, writes } = open(paris, false);
    act(() => form.current.setEndDateTime("2026-12-07T01:30"));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") writes.push(String(init.body));
      return new Response(null, { status: init.method === "GET" ? 503 : 204 });
    });
    await expect(save()).rejects.toThrow();
    expect(writes).toHaveLength(0);
  });

  it("replaces the duration of a single event with a new end", async () => {
    const { form, save } = open(["DTSTART:20261207T090000Z", "DURATION:PT30M"], false);
    act(() => form.current.setEndDateTime("2026-12-07T11:30"));
    const saved = await save();
    expect(saved.end?.date).toEqual(new Date("2026-12-07T10:30:00Z"));
    expect(saved.duration).toBeUndefined();
  });

  describe("in an invitation to some occurrences only", () => {
    const times = ["DTSTART:20261207T090000Z", "DURATION:PT30M"];
    const openOccurrence = (inForm: string, inFile = "RECURRENCE-ID:20261207T080000Z") => {
      const opened = open([inFile, ...times], false);
      const date = new Date(inForm);
      opened.event.recurrenceId = {
        value: {
          type: "DATE-TIME",
          date,
          local: { date, timezone: "Europe/Paris", tzoffset: "+0100" },
        },
      };
      return opened;
    };

    it("keeps the stored times and date of the occurrence", async () => {
      const { form, stored, save } = openOccurrence("2026-12-07T09:00:00Z");
      act(() => form.current.setTitle("New title"));
      const saved = await save();
      expect(saved.summary).toBe("New title");
      expect(saved.start).toEqual(stored.start);
      expect(saved.end).toBeUndefined();
      expect(saved.duration).toEqual(stored.duration);
      expect(saved.recurrenceId).toEqual(stored.recurrenceId);
      expect(saved.attendees?.[0].partstat).toBe("ACCEPTED");
    });

    it("finds an occurrence in the first of two repeated hours", async () => {
      const { form, stored, save } = openOccurrence(
        "2026-10-25T02:30:00Z",
        "RECURRENCE-ID:20261025T003000Z",
      );
      act(() => form.current.setTitle("New title"));
      expect((await save()).recurrenceId).toEqual(stored.recurrenceId);
    });

    it("keeps the other occurrences of the file", async () => {
      const { form, save, writes } = openOccurrence(
        "2026-12-07T09:00:00Z",
        [
          "RECURRENCE-ID:20261206T080000Z",
          "DTSTART:20261206T080000Z",
          "DURATION:PT30M",
          "SUMMARY:Other",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:team",
          "DTSTAMP:20261001T000000Z",
          "RECURRENCE-ID:20261207T080000Z",
        ].join("\r\n"),
      );
      act(() => form.current.setTitle("New title"));
      await save();
      expect(
        parseIcs(writes[0]).events!.map((e) => [e.recurrenceId?.value.date, e.summary]),
      ).toEqual([
        [new Date("2026-12-06T08:00:00Z"), "Other"],
        [new Date("2026-12-07T08:00:00Z"), "New title"],
      ]);
    });

    it("stops if the file has only another occurrence", async () => {
      const { form, save, writes } = openOccurrence("2026-12-14T09:00:00Z");
      act(() => form.current.setTitle("New title"));
      await expect(save()).rejects.toThrow("Source event not found");
      expect(writes).toHaveLength(0);
    });
  });

  it("writes a single event when a later occurrence stops the series", async () => {
    const { event, form, save } = open(paris, true, 7);
    const date = new Date("2026-12-14T00:30:00Z");
    event.recurrenceId = {
      value: {
        type: "DATE-TIME",
        date,
        local: { date, timezone: "Europe/Paris", tzoffset: "+0100" },
      },
    };
    act(() => form.current.setRecurrence(undefined));
    const saved = await save();
    expect(saved.recurrenceId).toBeUndefined();
    expect(saved.start.local?.date).toEqual(date);
  });
});

const timed = (start: string, end: string) => [`DTSTART:${start}`, `DTEND:${end}`];

describe("changing the time of a series (#259)", () => {
  it.each([
    ["in Paris", paris],
    ["in UTC", timed("20261206T233000Z", "20261207T000000Z")],
    [
      "in another timezone",
      [
        "DTSTART;TZID=America/New_York:20261206T183000",
        "DTEND;TZID=America/New_York:20261206T190000",
      ],
    ],
  ] as const)("moves a series stored %s from a later meeting", async (_name, times) => {
    const { form, stored, save } = open(times, true, 0, {
      shown: ["2026-12-14T00:30:00Z", "2026-12-14T01:00:00Z"],
    });
    act(() => {
      form.current.setStartDateTime("2026-12-14T00:45");
      form.current.setEndDateTime("2026-12-14T01:45");
    });
    const saved = await save();
    expect(saved.start.date).toEqual(new Date("2026-12-06T23:45:00Z"));
    expect(saved.end?.date).toEqual(new Date("2026-12-07T00:45:00Z"));
    expect(saved.start.local?.timezone).toBe(stored.start.local?.timezone);
  });

  it("moves the cancelled dates of a series in UTC with its start", async () => {
    const { form, save } = open(
      [...timed("20261206T233000Z", "20261207T000000Z"), "EXDATE:20261208T233000Z"],
      true,
      0,
      { shown: ["2026-12-07T00:30:00Z", "2026-12-07T01:00:00Z"] },
    );
    act(() => {
      form.current.setStartDateTime("2026-12-07T00:45");
      form.current.setEndDateTime("2026-12-07T01:15");
    });
    const saved = await save();
    expect(saved.exceptionDates?.map((value) => value.date)).toEqual([
      new Date("2026-12-08T23:45:00Z"),
    ]);
  });

  it("keeps the duration when the meeting now ends on the next day", async () => {
    const { form, save } = open([
      "DTSTART;TZID=Europe/Paris:20261207T220000",
      "DTEND;TZID=Europe/Paris:20261207T230000",
    ]);
    act(() => {
      form.current.setStartDateTime("2026-12-07T23:30");
      form.current.setEndDateTime("2026-12-08T00:30");
    });
    const saved = await save();
    expect(saved.start.date).toEqual(new Date("2026-12-07T22:30:00Z"));
    expect(saved.end?.date).toEqual(new Date("2026-12-07T23:30:00Z"));
  });

  it("keeps the start when only the end changes, across a DST change", async () => {
    const { form, stored, save } = open(timed("20260104T223000Z", "20260104T230000Z"), true, 0, {
      shown: ["2026-07-06T00:30:00Z", "2026-07-06T01:00:00Z"],
    });
    act(() => form.current.setEndDateTime("2026-07-06T01:30"));
    const saved = await save();
    expect(saved.start).toEqual(stored.start);
    expect(saved.end?.date).toEqual(new Date("2026-01-04T23:30:00Z"));
  });

  it("saves the requested time on the day of a DST change", async () => {
    const { form, save } = open(timed("20260329T003000Z", "20260329T010000Z"), true, 0, {
      shown: ["2026-03-29T01:30:00Z", "2026-03-29T03:00:00Z"],
    });
    act(() => {
      form.current.setStartDateTime("2026-03-29T03:30");
      form.current.setEndDateTime("2026-03-29T04:00");
    });
    const saved = await save();
    expect(saved.start.date).toEqual(new Date("2026-03-29T01:30:00Z"));
    expect(saved.end?.date).toEqual(new Date("2026-03-29T02:00:00Z"));
  });

  describe("in the hour that occurs twice", () => {
    it.each([
      // 02:30 in Paris is 00:30Z, then 01:30Z.
      ["first", timed("20261025T003000Z", "20261025T013000Z"), "02:30", "02:30"],
      ["second", timed("20261025T013000Z", "20261025T020000Z"), "02:30", "03:00"],
    ] as const)("sets the end from a start in the %s hour", async (_name, times, start, end) => {
      const { form, stored, save } = open(times, true, 0, {
        shown: [`2026-10-25T${start}:00Z`, `2026-10-25T${end}:00Z`],
      });
      act(() => form.current.setEndDateTime("2026-10-25T03:30"));
      const saved = await save();
      expect(saved.start).toEqual(stored.start);
      expect(saved.end?.date).toEqual(new Date("2026-10-25T02:30:00Z"));
    });

    it("keeps the duration of a series in another timezone", async () => {
      // On 1 November, 01:45 to 02:15 in New York goes over the change.
      const { form, stored, save } = open(
        [
          "DTSTART;TZID=America/New_York:20261031T014500",
          "DTEND;TZID=America/New_York:20261031T020000",
        ],
        true,
        0,
        { shown: ["2026-11-01T06:45:00Z", "2026-11-01T07:00:00Z"] },
      );
      act(() => form.current.setEndDateTime("2026-11-01T07:15"));
      const saved = await save();
      expect(saved.start).toEqual(stored.start);
      expect(saved.end?.local?.date).toEqual(new Date("2026-10-31T02:15:00Z"));
    });

    describe("from an occurrence that has its own time", () => {
      const openOverride = (times: readonly string[], shown: readonly [string, string]) =>
        open(timed("20261024T080000Z", "20261024T090000Z"), true, 0, {
          shown,
          occurrence: "2026-10-25T09:00:00Z",
          override: ["RECURRENCE-ID:20261025T080000Z", ...times],
        });
      const timesIn = (body: string) => {
        const { start, end } = parseIcs(body).events!.find((e) => e.recurrenceId)!;
        return [start.date, end?.date];
      };
      const second = timed("20261025T013000Z", "20261025T020000Z");
      const shown = ["2026-10-25T02:30:00Z", "2026-10-25T03:00:00Z"] as const;

      it("sets a new end after a start in the second hour", async () => {
        const { form, save, writes } = openOverride(second, shown);
        act(() => form.current.setEndDateTime("2026-10-25T02:45"));
        const saved = await save();
        expect(saved.end?.date).toEqual(new Date("2026-10-24T08:15:00Z"));
        // The parser would hide a local end, which means the first 02:45.
        expect(writes[0]).toMatch(/DTSTART[^:]*:20261025T013000Z\r/);
        expect(writes[0]).toMatch(/DTEND[^:]*:20261025T014500Z\r/);
      });

      it("sets a new start and keeps the duration", async () => {
        const { form, save, writes } = openOverride(second, shown);
        act(() => {
          form.current.setStartDateTime("2026-10-25T10:00");
          form.current.setEndDateTime("2026-10-25T10:30");
        });
        await save();
        expect(timesIn(writes[0])).toEqual([
          new Date("2026-10-25T09:00:00Z"),
          new Date("2026-10-25T09:30:00Z"),
        ]);
      });

      it("does not save an end that the timezone of the occurrence cannot tell", async () => {
        // The new end is the second 02:15, after a start at the first 02:45.
        const { form, save, writes } = openOverride(
          ["DTSTART;TZID=Europe/Paris:20261025T014500", "DTEND;TZID=Europe/Paris:20261025T030000"],
          ["2026-10-25T01:45:00Z", "2026-10-25T03:00:00Z"],
        );
        act(() => {
          form.current.setStartDateTime("2026-10-25T02:45");
          form.current.setEndDateTime("2026-10-25T02:15");
        });
        await expect(save()).rejects.toThrow("Cannot write the times");
        expect(writes).toHaveLength(0);
      });
    });

    it("does not save an end that the format cannot tell from the start", async () => {
      const { form, save, writes } = open(
        ["DTSTART;TZID=Europe/Paris:20261025T013000", "DTEND;TZID=Europe/Paris:20261025T024500"],
        true,
        7,
      );
      act(() => {
        form.current.setStartDateTime("2026-11-01T02:00");
        form.current.setEndDateTime("2026-11-01T03:15");
      });
      await expect(save()).rejects.toThrow("Cannot write the times");
      expect(writes).toHaveLength(0);
    });
  });

  it("keeps the duration of a series that starts on the day of a DST change", async () => {
    // 01:00 to 04:00 on this day lasts two hours.
    const { form, save } = open(
      ["DTSTART;TZID=Europe/Paris:20260329T010000", "DTEND;TZID=Europe/Paris:20260329T040000"],
      true,
      0,
      { shown: ["2026-04-06T01:00:00Z", "2026-04-06T03:00:00Z"] },
    );
    act(() => {
      form.current.setStartDateTime("2026-04-06T10:00");
      form.current.setEndDateTime("2026-04-06T12:00");
    });
    const saved = await save();
    expect(saved.start.local?.date).toEqual(new Date("2026-03-29T10:00:00Z"));
    expect(saved.end?.local?.date).toEqual(new Date("2026-03-29T12:00:00Z"));
  });

  it("does not save an end before the start", async () => {
    const { form, save, writes } = open(paris);
    act(() => form.current.setEndDateTime("2026-12-07T00:15"));
    await expect(save()).rejects.toThrow("Cannot write the times");
    expect(writes).toHaveLength(0);
  });

  it("keeps the new date of a single event that becomes a series", async () => {
    const { form, save } = open(paris, false);
    act(() => {
      form.current.setStartDateTime("2026-12-09T10:00");
      form.current.setEndDateTime("2026-12-09T10:30");
      form.current.setRecurrence({ frequency: "DAILY" });
    });
    const saved = await save();
    expect(saved.start.date).toEqual(new Date("2026-12-09T09:00:00Z"));
    expect(saved.end?.date).toEqual(new Date("2026-12-09T09:30:00Z"));
  });

  describe("with weekdays in another timezone", () => {
    // Sunday in UTC, Monday in Paris.
    const sunday = timed("20261206T233000Z", "20261207T000000Z");
    const shown = ["2026-12-07T00:30:00Z", "2026-12-07T01:00:00Z"] as const;
    const editStart = (form: ReturnType<typeof open>["form"]) =>
      act(() => {
        form.current.setStartDateTime("2026-12-07T01:30");
        form.current.setEndDateTime("2026-12-07T02:00");
      });

    it("keeps the weekday when only the end changes", async () => {
      const { form, stored, save } = open(sunday, true, 0, { rule: "FREQ=WEEKLY;BYDAY=SU", shown });
      act(() => form.current.setEndDateTime("2026-12-07T01:30"));
      const saved = await save();
      expect(saved.start).toEqual(stored.start);
      expect(saved.recurrenceRule?.byDay).toEqual([{ day: "SU" }]);
    });

    it("moves the weekdays with a start that changes day", async () => {
      const { form, save } = open(sunday, true, 0, { rule: "FREQ=WEEKLY;BYDAY=SU,WE", shown });
      editStart(form);
      const saved = await save();
      expect(saved.start.date).toEqual(new Date("2026-12-07T00:30:00Z"));
      expect(saved.recurrenceRule?.byDay).toEqual([{ day: "MO" }, { day: "TH" }]);
    });

    it.each([
      ["the end of the last day", "20261220T235959Z", "2026-12-21T00:30:00Z"],
      ["the last start", "20261220T233000Z", "2026-12-21T00:30:00Z"],
      ["a later day", "20261223T120000Z", "2026-12-23T12:00:00Z"],
    ])("keeps the last occurrence when UNTIL is %s", async (_name, until, expected) => {
      const { form, save } = open(sunday, true, 0, {
        rule: `FREQ=WEEKLY;BYDAY=SU;UNTIL=${until}`,
        shown,
      });
      editStart(form);
      expect((await save()).recurrenceRule?.until?.date).toEqual(new Date(expected));
    });

    it("keeps UNTIL when the start stays before it on the same day", async () => {
      const { form, save } = open(sunday, true, 0, {
        rule: "FREQ=WEEKLY;BYDAY=SU;UNTIL=20261220T235959Z",
        shown,
      });
      act(() => form.current.setStartDateTime("2026-12-07T00:45"));
      const { until } = (await save()).recurrenceRule!;
      expect(until?.date).toEqual(new Date("2026-12-20T23:59:59Z"));
    });

    it.each(["FREQ=MONTHLY;BYDAY=1SU", "FREQ=MONTHLY"])("does not move %s", async (rule) => {
      const { form, save, writes } = open(sunday, true, 0, { rule, shown });
      editStart(form);
      await expect(save()).rejects.toThrow("Cannot move the recurrence rule");
      expect(writes).toHaveLength(0);
    });

    it("moves the dates of the series when it becomes all-day", async () => {
      const { form, save, writes } = open([...sunday, "EXDATE:20261213T233000Z"], true, 0, {
        rule: "FREQ=WEEKLY;BYDAY=SU;UNTIL=20261220T235959Z",
        shown,
        override: [
          "RECURRENCE-ID:20261220T233000Z",
          ...timed("20261221T090000Z", "20261221T100000Z"),
        ],
      });
      act(() =>
        form.current.handleAllDayChange({
          target: { checked: true },
        } as React.ChangeEvent<HTMLInputElement>),
      );
      const saved = await save();
      expect(saved.start).toMatchObject({ type: "DATE", date: new Date("2026-12-07T00:00:00Z") });
      expect(saved.end).toMatchObject({ type: "DATE", date: new Date("2026-12-08T00:00:00Z") });
      expect(saved.recurrenceRule?.byDay).toEqual([{ day: "MO" }]);
      expect(writes[0]).toMatch(/UNTIL=20261221(;|\r)/);
      expect(writes[0]).toMatch(/EXDATE;VALUE=DATE:20261214\r/);
      expect(writes[0]).toMatch(/RECURRENCE-ID;VALUE=DATE:20261221\r/);
    });

    it("moves the dates of an all-day series when it gets a time", async () => {
      const { form, save, writes } = open(
        ["DTSTART;VALUE=DATE:20261207", "DTEND;VALUE=DATE:20261208", "EXDATE;VALUE=DATE:20261214"],
        true,
        0,
        { rule: "FREQ=WEEKLY;BYDAY=MO;UNTIL=20261221" },
      );
      act(() =>
        form.current.handleAllDayChange({
          target: { checked: false },
        } as React.ChangeEvent<HTMLInputElement>),
      );
      act(() => {
        form.current.setStartDateTime("2026-12-07T10:00");
        form.current.setEndDateTime("2026-12-07T11:00");
      });
      const saved = await save();
      expect(saved.start.date).toEqual(new Date("2026-12-07T09:00:00Z"));
      expect(saved.recurrenceRule?.until?.date).toEqual(new Date("2026-12-21T09:00:00Z"));
      expect(writes[0]).toMatch(/UNTIL=20261221T090000Z/);
      expect(saved.exceptionDates?.[0].date).toEqual(new Date("2026-12-14T09:00:00Z"));
    });
  });

  it.each([
    ["no end", ["DTSTART;TZID=Europe/Paris:20261207T003000"]],
    ["a duration", ["DTSTART;TZID=Europe/Paris:20261207T003000", "DURATION:PT15M"]],
  ])("saves a new end for a series with %s", async (_name, times) => {
    const { form, save } = open(times);
    act(() => form.current.setEndDateTime("2026-12-07T01:30"));
    const saved = await save();
    expect(saved.end?.date).toEqual(new Date("2026-12-07T00:30:00Z"));
    expect(saved.duration).toBeUndefined();
    expect(saved.attendees?.[0].partstat).toBe("NEEDS-ACTION");
  });

  describe("from an occurrence that has its own time", () => {
    // The series is at 10:00 in Paris. The occurrence of 8 December is at 12:00.
    const openMoved = () =>
      open(
        ["DTSTART;TZID=Europe/Paris:20261207T100000", "DTEND;TZID=Europe/Paris:20261207T110000"],
        true,
        0,
        {
          shown: ["2026-12-08T12:00:00Z", "2026-12-08T13:00:00Z"],
          occurrence: "2026-12-08T10:00:00Z",
          override: [
            "RECURRENCE-ID;TZID=Europe/Paris:20261208T100000",
            "DTSTART;TZID=Europe/Paris:20261208T120000",
            "DTEND;TZID=Europe/Paris:20261208T130000",
            "ORGANIZER:mailto:org@x.test",
            "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
          ],
        },
      );
    const overrideIn = (body: string) => parseIcs(body).events!.find((e) => e.recurrenceId)!;

    it("gives the requested time to the series and to the occurrence", async () => {
      const { form, save, writes } = openMoved();
      act(() => {
        form.current.setStartDateTime("2026-12-08T13:00");
        form.current.setEndDateTime("2026-12-08T14:00");
      });
      const saved = await save();
      expect(saved.start.date).toEqual(new Date("2026-12-07T12:00:00Z"));
      expect(saved.end?.date).toEqual(new Date("2026-12-07T13:00:00Z"));
      const override = overrideIn(writes[0]);
      expect(override.recurrenceId?.value.date).toEqual(new Date("2026-12-08T12:00:00Z"));
      expect(override.start.date).toEqual(new Date("2026-12-08T12:00:00Z"));
      expect(override.end?.date).toEqual(new Date("2026-12-08T13:00:00Z"));
      expect(override.attendees?.[0].partstat).toBe("NEEDS-ACTION");
    });

    it("keeps the start of the series when only the end changes", async () => {
      const { form, stored, save, writes } = openMoved();
      act(() => form.current.setEndDateTime("2026-12-08T13:30"));
      const saved = await save();
      expect(saved.start).toEqual(stored.start);
      expect(saved.end?.date).toEqual(new Date("2026-12-07T10:30:00Z"));
      const override = overrideIn(writes[0]);
      expect(override.start.date).toEqual(new Date("2026-12-08T11:00:00Z"));
      expect(override.end?.date).toEqual(new Date("2026-12-08T12:30:00Z"));
    });

    it("changes nothing when only the date changes", async () => {
      const { form, stored, save, writes } = openMoved();
      act(() => {
        form.current.setStartDateTime("2026-12-09T12:00");
        form.current.setEndDateTime("2026-12-09T13:00");
      });
      const saved = await save();
      expect(saved.start).toEqual(stored.start);
      expect(saved.end).toEqual(stored.end);
      const override = overrideIn(writes[0]);
      expect(override.recurrenceId?.value.date).toEqual(new Date("2026-12-08T09:00:00Z"));
      expect(override.start.date).toEqual(new Date("2026-12-08T11:00:00Z"));
      expect(override.attendees?.[0].partstat).toBe("ACCEPTED");
    });

    it("applies only the time when the date changes too", async () => {
      const { form, save, writes } = openMoved();
      act(() => {
        form.current.setStartDateTime("2026-12-09T13:00");
        form.current.setEndDateTime("2026-12-09T14:00");
      });
      expect((await save()).start.date).toEqual(new Date("2026-12-07T12:00:00Z"));
      const override = overrideIn(writes[0]);
      expect(override.start.date).toEqual(new Date("2026-12-08T12:00:00Z"));
      expect(override.end?.date).toEqual(new Date("2026-12-08T13:00:00Z"));
    });

    it("keeps both times when only the title changes", async () => {
      const { form, stored, save, writes } = openMoved();
      act(() => form.current.setTitle("New title"));
      expect((await save()).start).toEqual(stored.start);
      const override = overrideIn(writes[0]);
      expect(override.start.date).toEqual(new Date("2026-12-08T11:00:00Z"));
      expect(override.attendees?.[0].partstat).toBe("ACCEPTED");
    });
  });

  it.each(["BYHOUR=9", "BYMINUTE=0", "BYSECOND=0"])(
    "does not change the time of a rule with %s",
    async (part) => {
      const { form, save, writes } = open(timed("20261206T090000Z", "20261206T100000Z"), true, 0, {
        rule: `FREQ=DAILY;${part}`,
        shown: ["2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z"],
      });
      act(() => {
        form.current.setStartDateTime("2026-12-06T11:00");
        form.current.setEndDateTime("2026-12-06T12:00");
      });
      await expect(save()).rejects.toThrow("Cannot move the recurrence rule");
      expect(writes).toHaveLength(0);
    },
  );

  it("writes nothing when the series cannot be read", async () => {
    const { form, save, writes } = open(paris, true, 7);
    act(() => form.current.setEndDateTime("2026-12-14T01:30"));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") writes.push(String(init.body));
      return new Response(null, { status: init.method === "GET" ? 503 : 204 });
    });
    await expect(save()).rejects.toThrow();
    expect(writes).toHaveLength(0);
  });
});
