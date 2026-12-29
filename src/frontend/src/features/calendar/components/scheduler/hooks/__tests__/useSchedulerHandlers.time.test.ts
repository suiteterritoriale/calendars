import { act } from "react";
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
        form.current.eventTimeUpdate,
      ),
    );
    expect(writes).toHaveLength(1);
    return parseIcs(writes[0]).events![0];
  };
  return { form, stored, save, writes };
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

  it("stops if the resource no longer contains the selected event", async () => {
    const { form, save, writes } = open(paris);
    act(() => form.current.setTitle("New title"));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") writes.push(String(init.body));
      return new Response(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nEND:VCALENDAR\r\n",
      );
    });
    await expect(save()).rejects.toThrow("Stored event not found");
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
});

describe("changing the time of a series (#259)", () => {
  it.each([
    ["in Paris", paris],
    ["in UTC", ["DTSTART:20261206T233000Z", "DTEND:20261207T000000Z"]],
    [
      "in another timezone",
      [
        "DTSTART;TZID=America/New_York:20261206T183000",
        "DTEND;TZID=America/New_York:20261206T190000",
      ],
    ],
  ] as const)("keeps the first day of a series stored %s", async (_name, times) => {
    const { form, save } = open(times);
    act(() => {
      form.current.setStartDateTime("2026-12-14T00:45");
      form.current.setEndDateTime("2026-12-14T01:45");
    });
    const saved = await save();
    expect(saved.start.date).toEqual(new Date("2026-12-06T23:45:00Z"));
    expect(saved.end?.date).toEqual(new Date("2026-12-07T00:45:00Z"));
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
});
