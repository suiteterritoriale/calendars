/**
 * The saves of the scheduler write the hidden guest list that the user
 * chose, else the setting of the stored meeting.
 */
import { act } from "react";
import type { IcsEvent } from "ts-ics";
import type { Mock } from "vitest";

import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import type { CalDavService } from "../../../../services/dav/CalDavService";
import {
  hidesAttendees,
  parseIcs,
  withHiddenAttendees,
} from "../../../../services/dav/helpers/ics";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
} from "../../../../services/event-calendar/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import type { EventModalState } from "../../types";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL_A = "http://srv/cal/A/";
const CAL_B = "http://srv/cal/B/";
const EVENT_URL = `${CAL_A}evt.ics`;
const HIDDEN = "X-JMAP-HIDE-ATTENDEES:TRUE";

const ics = (rule: string[], ...extra: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    "BEGIN:VEVENT",
    "UID:evt",
    "DTSTAMP:20261101T000000Z",
    "DTSTART:20261201T090000Z",
    "DTEND:20261201T100000Z",
    ...rule,
    "SUMMARY:Meeting",
    ...extra,
    "ORGANIZER:mailto:org@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:a@x.test",
    "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:b@x.test",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

const DAILY = ["RRULE:FREQ=DAILY;COUNT=3"];

const stored = (rule: string[], hidden: boolean) =>
  parseIcs(ics(rule, ...(hidden ? [HIDDEN] : []))).events!;

/** A service whose calls are recorded in order. */
const service = (events: IcsEvent[]) => {
  const calls: string[] = [];
  const record =
    (name: string, result: object) =>
    async (..._args: unknown[]) => {
      calls.push(name);
      return result;
    };
  const svc = {
    fetchEvent: vi.fn(async (url: string) => {
      calls.push(`fetchEvent ${url}`);
      const etag = url === EVENT_URL ? '"stored"' : '"moved"';
      return { success: true, data: { url, etag, data: { events } } };
    }),
    setMeetingHidesAttendees: vi.fn(
      record("setMeetingHidesAttendees", { success: true, data: { etag: '"hidden"' } }),
    ),
    moveEvent: vi.fn(
      record("moveEvent", { success: true, data: { url: `${CAL_B}evt.ics`, etag: '"moved"' } }),
    ),
    updateEvent: vi.fn(record("updateEvent", { success: true, data: {} })),
    truncateRecurringSeries: vi.fn(record("truncateRecurringSeries", { success: true })),
    createEvent: vi.fn(record("createEvent", { success: true, data: {} })),
  };
  return { svc, calls };
};

/** Tell if the event of the first call of a write hides the list. */
const writtenHides = (write: Mock) =>
  hidesAttendees((write.mock.calls[0][0] as { event: IcsEvent }).event);

const render = (svc: object, modalState: Partial<EventModalState> = {}) =>
  renderHook(() =>
    useSchedulerHandlers({
      adapter: new EventCalendarAdapter(),
      caldavService: svc as unknown as CalDavService,
      calendarRef: { current: null },
      calendarUrl: CAL_A,
      modalState: {
        isOpen: true,
        mode: "edit",
        event: null,
        calendarUrl: CAL_A,
        eventUrl: EVENT_URL,
        etag: '"grid"',
        ...modalState,
      },
      setModalState: vi.fn(),
    }),
  );

describe("useSchedulerHandlers and the hidden guest list", () => {
  it("hides the list before the move that transfers the meeting", async () => {
    const events = stored([], false);
    const { svc, calls } = service(events);
    const hook = render(svc, { event: events[0] });

    await act(() =>
      hook.current.handleModalSave(withHiddenAttendees(events[0], true), CAL_B, "all", events[0]),
    );

    expect(calls.filter((c) => !c.startsWith("fetchEvent"))).toEqual([
      "setMeetingHidesAttendees",
      "moveEvent",
      "updateEvent",
    ]);
    expect(svc.setMeetingHidesAttendees).toHaveBeenCalledWith(EVENT_URL, "evt", true, '"stored"');
    expect(svc.moveEvent.mock.calls[0][0]).toMatchObject({ sourceEtag: '"hidden"' });
    expect(writtenHides(svc.updateEvent)).toBe(true);
  });

  it("moves at once when the list stays as stored", async () => {
    const events = stored([], true);
    const { svc } = service(events);
    const hook = render(svc, { event: events[0] });

    await act(() => hook.current.handleModalSave(events[0], CAL_B, "all", events[0]));

    expect(svc.setMeetingHidesAttendees).not.toHaveBeenCalled();
    expect(svc.moveEvent.mock.calls[0][0]).toMatchObject({ sourceEtag: '"stored"' });
  });

  it("keeps the stored setting when the user did not change it", async () => {
    // Another editor hid the list after this form opened.
    const opened = stored([], false)[0];
    const { svc } = service(stored([], true));
    const hook = render(svc, { event: opened });

    await act(() =>
      hook.current.handleModalSave({ ...opened, summary: "Renamed" }, CAL_A, "all", opened),
    );

    expect(writtenHides(svc.updateEvent)).toBe(true);
  });

  it("writes the choice of the user", async () => {
    const opened = stored([], true)[0];
    const { svc } = service(stored([], true));
    const hook = render(svc, { event: opened });

    await act(() =>
      hook.current.handleModalSave(withHiddenAttendees(opened, false), CAL_A, "all", opened),
    );

    expect(writtenHides(svc.updateEvent)).toBe(false);
  });

  it("gives the new series of a split the setting of the stored series", async () => {
    const opened = stored(DAILY, false)[0];
    const { svc } = service(stored(DAILY, true));
    const hook = render(svc, { event: opened });

    await act(() => hook.current.handleModalSave(opened, CAL_A, "future", opened));

    expect(svc.truncateRecurringSeries).toHaveBeenCalledOnce();
    expect(writtenHides(svc.createEvent)).toBe(true);
  });

  it("gives the new series of a drag the setting of the stored series", async () => {
    const adapter = new EventCalendarAdapter();
    const { svc } = service(stored(DAILY, true));
    const hook = render(svc);
    const oldEvent = adapter.icsEventToEventCalendarEvent(
      stored(DAILY, false)[0],
      CAL_A,
      EVENT_URL,
    );
    const event: EventCalendarEvent = { ...oldEvent, start: "2026-12-01T11:00:00.000" };
    const info = { event, oldEvent, revert: vi.fn() } as unknown as EventCalendarEventDropInfo;

    await act(() => hook.current.handleEventDrop(info));
    await act(() => hook.current.handlePendingRecurringConfirm("future"));

    expect(info.revert).not.toHaveBeenCalled();
    expect(writtenHides(svc.createEvent)).toBe(true);
  });
});
