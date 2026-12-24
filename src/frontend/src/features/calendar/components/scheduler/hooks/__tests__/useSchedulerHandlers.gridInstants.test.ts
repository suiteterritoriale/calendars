/**
 * Two changes of a simple event on the grid, one after the other, with no
 * reload. The second one starts from the saved dates of the first one.
 */
import { act } from "react";

import type { CalDavService } from "../../../../services/dav/CalDavService";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import { parseIcs } from "../../../../services/dav/helpers/ics";
import { toOccurrenceInstant } from "../../../../services/dav/helpers/timezone";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
  EventCalendarEventResizeInfo,
} from "../../../../services/dav/types/event-calendar";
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

describe("useSchedulerHandlers, two changes on the grid", () => {
  it("does not restore the old end after a resize and a drag", async () => {
    // 00:00 EDT to 01:00 EST in New York.
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//test//EN",
      "BEGIN:VEVENT",
      "UID:evt",
      "DTSTAMP:20261001T000000Z",
      "DTSTART:20261101T040000Z",
      "DTEND:20261101T060000Z",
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
    const updateEvent = vi.fn(
      async (_params: { event: ReturnType<typeof adapter.toIcsEvent> }) => ({
        success: true,
        data: { etag: '"2"' },
      }),
    );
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
    const at = (time: string) => new Date(`2026-11-01T${time}:00`);
    const resized = { ...input, start: at("00:00"), end: at("00:30") };

    await act(() =>
      hook.current.handleEventResize({
        event: resized,
        revert: vi.fn(),
      } as unknown as EventCalendarEventResizeInfo),
    );
    const saved = grid.updateEvent.mock.calls[0][0] as EventCalendarEvent;
    await act(() =>
      hook.current.handleEventDrop({
        event: { ...saved, start: at("00:30"), end: at("01:00") },
        oldEvent: saved,
        revert: vi.fn(),
      } as unknown as EventCalendarEventDropInfo),
    );

    const { start, end } = updateEvent.mock.calls[1][0].event;
    expect(toOccurrenceInstant(start)).toEqual(new Date("2026-11-01T04:30:00Z"));
    expect(toOccurrenceInstant(end!)).toEqual(new Date("2026-11-01T05:00:00Z"));
  });
});
