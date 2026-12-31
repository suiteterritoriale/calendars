import { act } from "react";
import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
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
function open(times: readonly string[], recurring = true, dayOffset = 0) {
  const file = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:team",
    "DTSTAMP:20261001T000000Z",
    ...times,
    ...(recurring ? ["RRULE:FREQ=DAILY"] : []),
    "SUMMARY:Meeting",
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
    "END:VEVENT",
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
    const openOccurrence = (
      inForm: string,
      inFile = "RECURRENCE-ID:20261207T080000Z",
      tzoffset = "+0100",
    ) => {
      const opened = open([inFile, ...times], false);
      const date = new Date(inForm);
      opened.event.recurrenceId = {
        value: {
          type: "DATE-TIME",
          date,
          local: { date, timezone: "Europe/Paris", tzoffset },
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

    describe("in the hour that occurs twice", () => {
      // 02:30 in Paris is 00:30Z at +0200, then 01:30Z at +0100.
      const first = "RECURRENCE-ID:20261025T003000Z";
      const second = "RECURRENCE-ID:20261025T013000Z";
      const withOther = (other: string, last: string) =>
        [
          other,
          ...times,
          "SUMMARY:Other",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:team",
          "DTSTAMP:20261001T000000Z",
          last,
        ].join("\r\n");
      const summaries = (body: string) =>
        parseIcs(body).events!.map((e) => [e.recurrenceId?.value.date.toISOString(), e.summary]);

      it.each([
        ["first", "+0200", "2026-10-25T00:30:00.000Z"],
        ["second", "+0100", "2026-10-25T01:30:00.000Z"],
      ])("changes only the %s one, in any file order", async (_name, offset, selected) => {
        for (const file of [withOther(first, second), withOther(second, first)]) {
          const { form, save, writes } = openOccurrence("2026-10-25T02:30:00Z", file, offset);
          act(() => form.current.setTitle("New title"));
          await save();
          const saved = summaries(writes[0]);
          expect(saved).toHaveLength(2);
          expect(saved.filter(([, summary]) => summary === "New title")).toEqual([
            [selected, "New title"],
          ]);
          expect(new Set(saved.map(([date]) => date)).size).toBe(2);
        }
      });

      it.each([
        ["the first one is missing", second, "+0200"],
        ["the second one is missing", first, "+0100"],
        ["the offset does not fit the timezone", first, "+0000"],
        ["the file has the date twice", withOther(first, first), "+0200"],
      ])("stops if %s", async (_name, file, offset) => {
        const { form, save, writes } = openOccurrence("2026-10-25T02:30:00Z", file, offset);
        act(() => form.current.setTitle("New title"));
        await expect(save()).rejects.toThrow("Source event not found");
        expect(writes).toHaveLength(0);
      });
    });

    it("stops if a wrong offset gives the date of another occurrence", async () => {
      const { form, save, writes } = openOccurrence(
        "2026-12-07T09:00:00Z",
        "RECURRENCE-ID:20261207T090000Z",
        "+0000",
      );
      act(() => form.current.setTitle("New title"));
      await expect(save()).rejects.toThrow("Source event not found");
      expect(writes).toHaveLength(0);
    });

    it("does not confuse the same local time in two timezones", async () => {
      const { form, save, writes } = openOccurrence(
        "2026-12-07T09:00:00Z",
        [
          "RECURRENCE-ID;TZID=America/New_York:20261207T090000",
          ...times,
          "SUMMARY:Other",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:team",
          "DTSTAMP:20261001T000000Z",
          "RECURRENCE-ID;TZID=Europe/Paris:20261207T090000",
        ].join("\r\n"),
      );
      act(() => form.current.setTitle("New title"));
      await save();
      expect(parseIcs(writes[0]).events!.map((e) => e.summary)).toEqual(["Other", "New title"]);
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
