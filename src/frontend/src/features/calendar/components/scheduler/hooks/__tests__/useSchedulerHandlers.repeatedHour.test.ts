/**
 * A "this and future" edit of a UTC series, when the edited date is in
 * the hour that occurs twice at the end of daylight saving time.
 */
import { act } from "react";

import type { CalDavService } from "../../../../services/dav/CalDavService";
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

/** A weekly series in UTC. The date of 2026-11-08 is deleted. */
const series = (time: string) =>
  parseIcs(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//test//EN",
      "BEGIN:VEVENT",
      "UID:evt",
      "DTSTAMP:20261001T000000Z",
      `DTSTART:20261025T${time}Z`,
      "DURATION:PT15M",
      "RRULE:FREQ=WEEKLY",
      `EXDATE:20261108T${time}Z`,
      "SUMMARY:Meeting",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  ).events!;

// 01:30 occurs twice in New York on 2026-11-01: at 05:30Z and at 06:30Z.
describe.each(["053000", "063000"])("split of a UTC series at %s", (time) => {
  const adapter = new EventCalendarAdapter();
  const events = series(time);
  const instant = new Date(`2026-11-01T${time.slice(0, 2)}:30:00Z`);
  const grid = adapter.icsEventToEventCalendarEvent(events[0], CAL, EVENT_URL);
  const occurrence = {
    ...grid,
    start: instant,
    end: new Date(instant.getTime() + 15 * 60_000),
    extendedProps: {
      ...grid.extendedProps,
      timezone: "America/New_York",
      recurrenceId: instant,
    },
  } as unknown as EventCalendarEvent;
  const opened = adapter.toIcsEvent(occurrence);

  const render = () => {
    const createEvent = vi.fn(async (_params: { event: typeof opened }) => ({
      success: true,
      data: {},
    }));
    const svc = {
      fetchEvent: async () => ({ success: true, data: { etag: '"e"', data: { events } } }),
      truncateRecurringSeries: async () => ({ success: true }),
      createEvent,
    };
    const hook = renderHook(() =>
      useSchedulerHandlers({
        adapter,
        caldavService: svc as unknown as CalDavService,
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
    const deletedDates = () =>
      createEvent.mock.calls[0][0].event.exceptionDates?.map((d) => d.local?.date.toISOString());
    return { hook, deletedDates };
  };

  it("keeps the deleted date after a save of the form", async () => {
    const { hook, deletedDates } = render();

    await act(() => hook.current.handleModalSave(opened, CAL, "future"));

    expect(deletedDates()).toEqual(["2026-11-08T01:30:00.000Z"]);
  });

  it("keeps the deleted date after a drag", async () => {
    const { hook, deletedDates } = render();
    const info = { event: occurrence, oldEvent: occurrence, revert: vi.fn() };

    await act(() => hook.current.handleEventDrop(info as unknown as EventCalendarEventDropInfo));
    await act(() => hook.current.handlePendingRecurringConfirm("future"));

    expect(info.revert).not.toHaveBeenCalled();
    expect(deletedDates()).toEqual(["2026-11-08T01:30:00.000Z"]);
  });
});
