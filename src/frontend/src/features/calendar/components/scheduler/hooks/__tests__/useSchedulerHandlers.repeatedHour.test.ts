/**
 * The two PUT bodies of a "this and future" change of a UTC series, when
 * the date is in the hour that occurs twice at the end of daylight saving
 * time.
 */
import { act } from "react";

import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
} from "../../../../services/dav/types/event-calendar";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL = "http://srv/cal/A/";
const EVENT_URL = `${CAL}evt.ics`;
const DAY_MS = 24 * 60 * 60 * 1000;

const icsUtc = (date: Date) => date.toISOString().replace(/[-:]|\.000/g, "");

/**
 * A daily series in UTC that starts one week before `instant`. The dates
 * two days before and after are deleted, and the date itself has an answer.
 */
const seriesAround = (instant: Date): string => {
  const at = (days: number) => icsUtc(new Date(instant.getTime() + days * DAY_MS));
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261001T000000Z",
    `DTSTART:${at(-7)}`,
    "DURATION:PT15M",
    "RRULE:FREQ=DAILY",
    `EXDATE:${at(-2)}`,
    `EXDATE:${at(2)}`,
    "SUMMARY:Meeting",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261001T000000Z",
    `RECURRENCE-ID:${at(0)}`,
    `DTSTART:${at(0)}`,
    "DURATION:PT15M",
    "SUMMARY:Meeting",
    "ATTENDEE;PARTSTAT=DECLINED:mailto:guest@x.test",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
};

/** Give the values of a property, without its parameters. */
const values = (body: string, name: string): string[] =>
  body
    .split(/\r?\n/)
    .filter((line) => line.startsWith(`${name}:`) || line.startsWith(`${name};`))
    .map((line) => line.slice(line.indexOf(":") + 1));

describe.each([
  ["America/New_York", "2026-11-01T05:30:00Z", "20261031T235959Z"],
  ["America/New_York", "2026-11-01T06:30:00Z", "20261031T235959Z"],
  ["Europe/Paris", "2026-10-25T00:30:00Z", "20261024T235959Z"],
  ["Europe/Paris", "2026-10-25T01:30:00Z", "20261024T235959Z"],
])("change of a UTC series in %s at %s", (timezone, time, until) => {
  const instant = new Date(time);
  const at = (days: number) => icsUtc(new Date(instant.getTime() + days * DAY_MS));
  const ics = seriesAround(instant);
  const { events } = parseIcs(ics);
  const adapter = new EventCalendarAdapter();
  const grid = adapter.icsEventToEventCalendarEvent(events![0], CAL, EVENT_URL);
  const occurrenceAt = (start: Date) =>
    ({
      ...grid,
      start,
      end: new Date(start.getTime() + 15 * 60_000),
      extendedProps: { ...grid.extendedProps, timezone, recurrenceId: instant },
    }) as unknown as EventCalendarEvent;
  const occurrence = occurrenceAt(instant);
  const opened = adapter.toIcsEvent(occurrence);

  const render = () => {
    const service = new CalDavService();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (service as any)._calendars.set(CAL, { url: CAL });
    vi.spyOn(service, "fetchEvent").mockResolvedValue({
      success: true,
      data: { url: EVENT_URL, calendarUrl: CAL, etag: '"e"', data: parseIcs(ics) },
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) =>
        init?.method === "GET" ? new Response(ics) : new Response(null, { status: 204 }),
      );
    const hook = renderHook(() =>
      useSchedulerHandlers({
        adapter,
        caldavService: service,
        calendarRef: { current: null },
        calendarUrl: CAL,
        modalState: {
          isOpen: true,
          mode: "edit",
          event: opened,
          calendarUrl: CAL,
          eventUrl: EVENT_URL,
          etag: '"e"',
        },
        setModalState: vi.fn(),
      }),
    );
    const putBodies = () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === "PUT")
        .map(([, init]) => String(init!.body));
    return { hook, putBodies };
  };

  const expectOldSeriesEnds = (body: string) => {
    expect(values(body, "RRULE")).toContain(`FREQ=DAILY;UNTIL=${until}`);
    expect(values(body, "EXDATE")).toEqual([at(-2)]);
    expect(values(body, "RECURRENCE-ID")).toEqual([]);
  };

  const drag = async (hook: ReturnType<typeof render>["hook"], start: Date) => {
    const info = { event: occurrenceAt(start), oldEvent: occurrence, revert: vi.fn() };
    await act(() => hook.current.handleEventDrop(info as unknown as EventCalendarEventDropInfo));
    await act(() => hook.current.handlePendingRecurringConfirm("future"));
    expect(info.revert).not.toHaveBeenCalled();
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the instant after a title edit", async () => {
    const { hook, putBodies } = render();

    await act(() =>
      hook.current.handleModalSave({ ...opened, summary: "New title" }, CAL, "future"),
    );

    const [oldSeries, newSeries] = putBodies();
    expectOldSeriesEnds(oldSeries);
    expect(values(newSeries, "DTSTART")).toEqual([at(0), at(0)]);
    expect(values(newSeries, "RECURRENCE-ID")).toEqual([at(0)]);
    expect(values(newSeries, "EXDATE")).toEqual([at(2)]);
    expect(newSeries).toContain("PARTSTAT=DECLINED");
  });

  it("moves the series by 15 minutes in the hour", async () => {
    const { hook, putBodies } = render();
    const start = new Date(instant.getTime() + 15 * 60_000);

    await drag(hook, start);

    const [oldSeries, newSeries] = putBodies();
    expectOldSeriesEnds(oldSeries);
    expect(values(newSeries, "DTSTART")).toEqual([icsUtc(start), icsUtc(start)]);
    expect(values(newSeries, "EXDATE")).toEqual([icsUtc(new Date(start.getTime() + 2 * DAY_MS))]);
  });

  it("uses the timezone after a move out of the hour", async () => {
    const { hook, putBodies } = render();
    const start = new Date(`${time.slice(0, 10)}T15:00:00Z`);
    const day = time.slice(0, 10).replaceAll("-", "");
    const wall = `${day}T${timezone === "Europe/Paris" ? "16" : "10"}0000`;

    await drag(hook, start);

    const [oldSeries, newSeries] = putBodies();
    expectOldSeriesEnds(oldSeries);
    expect(newSeries).toContain(`DTSTART;VALUE=DATE-TIME;TZID=${timezone}:${wall}`);
    expect(newSeries).toContain(`RECURRENCE-ID;VALUE=DATE-TIME;TZID=${timezone}:${wall}`);
  });

  it("ends the series on the day before after a delete", async () => {
    const { hook, putBodies } = render();

    await act(() => hook.current.handleModalDelete(opened, CAL, "future"));

    expect(putBodies()).toHaveLength(1);
    expectOldSeriesEnds(putBodies()[0]);
  });
});
