/**
 * Two changes of a simple event on the grid, one after the other, with no
 * reload. The second one starts from the saved dates of the first one.
 */
import { act } from "react";
import { createCalendar, DayGrid, destroyCalendar } from "@event-calendar/core";

import type { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import { toOccurrenceInstant } from "../../../../services/dav/helpers/timezone";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
  EventCalendarEventResizeInfo,
} from "../../../../services/event-calendar/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.hoisted(() => vi.stubEnv("TZ", "America/New_York"));
vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

afterAll(() => {
  vi.unstubAllEnvs();
});

const CAL = "http://srv/cal/A/";

const at = (time: string) => new Date(`2026-11-01T${time}:00`);

const render = (start: string, end: string, etag: string | undefined = '"2"') => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261001T000000Z",
    `DTSTART:20261101T${start}Z`,
    `DTEND:20261101T${end}Z`,
    "SUMMARY:Meeting",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const adapter = new EventCalendarAdapter();
  const input = adapter.icsEventToEventCalendarEvent(
    parseIcs(ics).events![0],
    CAL,
    `${CAL}evt.ics`,
  );
  const updateEvent = vi.fn(async (_params: { event: ReturnType<typeof adapter.toIcsEvent> }) => ({
    success: true,
    data: { etag },
  }));
  const grid = { updateEvent: vi.fn(), refetchEvents: vi.fn() };
  const hook = renderHook(() =>
    useSchedulerHandlers({
      adapter,
      caldavService: { updateEvent } as unknown as CalDavService,
      calendarRef: { current: grid as never },
      calendarUrl: CAL,
      modalState: { isOpen: false, mode: "create", event: null, calendarUrl: CAL },
      setModalState: vi.fn(),
    }),
  );
  const change = async (
    kind: "handleEventDrop" | "handleEventResize",
    from: object,
    dates: { start: Date; end: Date },
  ) => {
    const info = { event: { ...from, ...dates }, oldEvent: from, revert: vi.fn() };
    await act(() =>
      hook.current[kind](
        info as unknown as EventCalendarEventDropInfo & EventCalendarEventResizeInfo,
      ),
    );
    return grid.updateEvent.mock.lastCall?.[0] as EventCalendarEvent;
  };
  const savedInstants = () => {
    const event = updateEvent.mock.lastCall![0].event;
    return [event.start, event.end!].map((value) => toOccurrenceInstant(value).toISOString());
  };
  return { adapter, input, grid, change, savedInstants };
};

describe("useSchedulerHandlers, two changes on the grid", () => {
  it("does not restore the old end after a resize and a drag", async () => {
    // 00:00 EDT to 01:00 EST in New York.
    const { input, change, savedInstants } = render("040000", "060000");

    const saved = await change("handleEventResize", input, {
      start: at("00:00"),
      end: at("00:30"),
    });
    await change("handleEventDrop", saved, { start: at("00:30"), end: at("01:00") });

    expect(savedInstants()).toEqual(["2026-11-01T04:30:00.000Z", "2026-11-01T05:00:00.000Z"]);
  });

  it("keeps the duration when the event opens after a drag from the clock change", async () => {
    // 01:30 EDT to 01:30 EST in New York: one hour.
    const { adapter, input, change, savedInstants } = render("053000", "063000");
    const instants = ["2026-11-01T08:30:00.000Z", "2026-11-01T09:30:00.000Z"];

    const saved = await change("handleEventDrop", input, { start: at("03:30"), end: at("03:30") });

    expect(savedInstants()).toEqual(instants);
    expect(saved.end).toBe("2026-11-01T04:30:00.000");
    const opened = adapter.toIcsEvent(saved, { defaultTimezone: "America/New_York" });
    expect([opened.start, opened.end!].map((v) => toOccurrenceInstant(v).toISOString())).toEqual(
      instants,
    );
  });

  it.each([
    ["a timed event", false, at("11:00"), at("12:00")],
    ["an all-day event", true, new Date(2026, 10, 3), new Date(2026, 10, 4)],
  ])(
    "shows the saved dates of %s when today has another offset",
    async (_name, allDay, start, end) => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      vi.useFakeTimers({ now: new Date("2026-07-01T12:00:00Z"), toFake: ["Date"] });
      const { input, change } = render("150000", "160000");
      const calendar = createCalendar(document.createElement("div"), [DayGrid], {
        events: [input as never],
      });

      const saved = await change("handleEventDrop", { ...input, allDay }, { start, end });
      calendar.updateEvent(saved as never);

      const shown = (
        calendar as unknown as { getEvents: () => EventCalendarEvent[] }
      ).getEvents()[0];
      expect([shown.start, shown.end]).toEqual([start, end]);
      await destroyCalendar(calendar);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  );

  it("reads the events again when the save gives no ETag", async () => {
    const { input, grid, change } = render("150000", "160000", "");

    await change("handleEventDrop", input, { start: at("11:00"), end: at("12:00") });

    expect(grid.updateEvent).not.toHaveBeenCalled();
    expect(grid.refetchEvents).toHaveBeenCalledOnce();
  });
});
