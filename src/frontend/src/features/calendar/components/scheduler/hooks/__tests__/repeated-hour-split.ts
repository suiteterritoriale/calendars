/**
 * The two PUT bodies of a "this and future" change of a UTC series, when
 * the date is in the hour that occurs twice at the end of daylight saving
 * time.
 *
 * The browser timezone is a constant of the modules. Thus, each test file
 * sets one timezone and calls `describeRepeatedHourSplit`. Without
 * `afterHour`, only the cases that depend on the side of UTC run.
 */
import { act } from "react";

import { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
} from "../../../../services/event-calendar/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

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

export const describeRepeatedHourSplit = (
  timezone: string,
  { times, until, afterHour }: { times: string[]; until: string; afterHour?: string },
) =>
  describe.each(times)(`change of a UTC series in ${timezone} at %s`, (time) => {
    const instant = new Date(time);
    const at = (days: number) => icsUtc(new Date(instant.getTime() + days * DAY_MS));
    const ics = seriesAround(instant);
    const adapter = new EventCalendarAdapter();
    // The expansion of the server gives each occurrence in UTC.
    const expanded = {
      ...parseIcs(ics).events!.find((e) => e.recurrenceId)!,
      recurrenceRule: { frequency: "DAILY" as const },
    };
    const input = adapter.icsEventToEventCalendarEvent(expanded, CAL, EVENT_URL);
    // The grid reads the local time and gives it back as a Date.
    const inGrid = (minutes = 0) => {
      const move = (value: Date | string) => {
        const date = new Date(value);
        date.setMinutes(date.getMinutes() + minutes);
        return date;
      };
      return {
        ...input,
        start: move(input.start),
        end: move(input.end!),
      } as unknown as EventCalendarEvent;
    };
    const occurrence = inGrid();
    const opened = adapter.toIcsEvent(occurrence, { defaultTimezone: timezone });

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

    const drag = async (
      hook: ReturnType<typeof render>["hook"],
      minutes: number,
      option: "this" | "future" = "future",
    ) => {
      const info = { event: inGrid(minutes), oldEvent: occurrence, revert: vi.fn() };
      await act(() => hook.current.handleEventDrop(info as unknown as EventCalendarEventDropInfo));
      await act(() => hook.current.handlePendingRecurringConfirm(option));
      expect(info.revert).not.toHaveBeenCalled();
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps the instant after a title edit", async () => {
      const { hook, putBodies } = render();

      await act(() =>
        hook.current.handleModalSave({ ...opened, summary: "New title" }, CAL, "future", opened),
      );

      const [oldSeries, newSeries] = putBodies();
      expectOldSeriesEnds(oldSeries);
      expect(values(newSeries, "DTSTART")).toEqual([at(0), at(0)]);
      const end = icsUtc(new Date(instant.getTime() + 15 * 60_000));
      expect(values(newSeries, "DTEND")).toEqual([end, end]);
      expect(values(newSeries, "RECURRENCE-ID")).toEqual([at(0)]);
      expect(values(newSeries, "EXDATE")).toEqual([at(2)]);
      expect(newSeries).toContain("PARTSTAT=DECLINED");
    });

    it("ends the series on the day before after a delete", async () => {
      const { hook, putBodies } = render();

      await act(() => hook.current.handleModalDelete(opened, CAL, "future"));

      expect(putBodies()).toHaveLength(1);
      expectOldSeriesEnds(putBodies()[0]);
    });

    // The other cases do not depend on the side of UTC.
    if (!afterHour) return;

    it("moves the series by 15 minutes in the hour", async () => {
      const { hook, putBodies } = render();
      const start = new Date(instant.getTime() - 15 * 60_000);

      await drag(hook, -15);

      const [oldSeries, newSeries] = putBodies();
      expectOldSeriesEnds(oldSeries);
      expect(values(newSeries, "DTSTART")).toEqual([icsUtc(start), icsUtc(start)]);
      const end = icsUtc(new Date(start.getTime() + 15 * 60_000));
      expect(values(newSeries, "DTEND")).toEqual([end, end]);
      expect(values(newSeries, "EXDATE")).toEqual([icsUtc(new Date(start.getTime() + 2 * DAY_MS))]);
    });

    it("uses the timezone after a move out of the hour", async () => {
      const { hook, putBodies } = render();
      const wall = `${afterHour.slice(0, 10).replaceAll("-", "")}T${afterHour.slice(11).replaceAll(":", "")}`;
      const minuteOfDay = (value: Date | string) =>
        new Date(value).getHours() * 60 + new Date(value).getMinutes();
      const minutes = minuteOfDay(afterHour) - minuteOfDay(occurrence.start);

      await drag(hook, minutes);

      const [oldSeries, newSeries] = putBodies();
      expectOldSeriesEnds(oldSeries);
      expect(newSeries).toContain(`DTSTART;VALUE=DATE-TIME;TZID=${timezone}:${wall}`);
      expect(newSeries).toContain(`RECURRENCE-ID;VALUE=DATE-TIME;TZID=${timezone}:${wall}`);
    });

    it("deletes this occurrence only", async () => {
      const { hook, putBodies } = render();

      await act(() => hook.current.handleModalDelete(opened, CAL, "this"));

      const [body] = putBodies();
      expect(values(body, "RECURRENCE-ID")).toEqual([]);
      expect(values(body, "EXDATE")).toEqual([at(-2), at(2), at(0)]);
    });

    it("edits this occurrence only", async () => {
      const { hook, putBodies } = render();

      await act(() =>
        hook.current.handleModalSave({ ...opened, summary: "New title" }, CAL, "this", opened),
      );

      const [body] = putBodies();
      expect(values(body, "RECURRENCE-ID")).toEqual([at(0)]);
      expect(values(body, "DTSTART")).toEqual([at(-7), at(0)]);
      expect(values(body, "DTEND")).toEqual([icsUtc(new Date(instant.getTime() + 15 * 60_000))]);
      expect(values(body, "SUMMARY")).toEqual(["Meeting", "New title"]);
    });

    it("drags this occurrence only", async () => {
      const { hook, putBodies } = render();

      await drag(hook, -15, "this");

      const [body] = putBodies();
      expect(values(body, "RECURRENCE-ID")).toEqual([at(0)]);
      expect(values(body, "DTSTART")).toEqual([
        at(-7),
        icsUtc(new Date(instant.getTime() - 15 * 60_000)),
      ]);
    });
  });
