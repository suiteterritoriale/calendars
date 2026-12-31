/**
 * A write that the server refuses with a 403 tells the user that they
 * cannot change the calendar, not that an unexpected error occurred.
 */
import { act } from "react";
import type { IcsEvent } from "ts-ics";

import { addErrorToast } from "@/features/ui/components/toaster/Toaster";
import { DavCallError } from "../../../../services/dav/caldav-helpers";
import { EventCalendarAdapter } from "../../../../services/event-calendar/EventCalendarAdapter";
import type { CalDavService } from "../../../../services/dav/CalDavService";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
} from "../../../../services/event-calendar/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL = "http://srv/cal/A/";
const EVENT_URL = `${CAL}evt.ics`;
const refused = { success: false, error: "Forbidden", status: 403 };

const event: IcsEvent = {
  uid: "evt",
  stamp: { date: new Date(Date.UTC(2026, 11, 1)) },
  start: { date: new Date(Date.UTC(2026, 11, 10, 9)) },
  end: { date: new Date(Date.UTC(2026, 11, 10, 10)) },
  summary: "Meeting",
};

const stored = { success: true, data: { url: EVENT_URL, etag: '"e"', data: { events: [event] } } };

const service = (result: object, fetched: object = stored) => ({
  fetchEvent: vi.fn(async () => fetched),
  updateEvent: vi.fn(async () => result),
  deleteEvent: vi.fn(async () => result),
});

const render = (svc: object) =>
  renderHook(() =>
    useSchedulerHandlers({
      adapter: new EventCalendarAdapter(),
      caldavService: svc as unknown as CalDavService,
      calendarRef: { current: null },
      calendarUrl: CAL,
      modalState: {
        isOpen: true,
        mode: "edit",
        event,
        calendarUrl: CAL,
        eventUrl: EVENT_URL,
        etag: '"e"',
      },
      setModalState: vi.fn(),
    }),
  );

const dropInfo = () => {
  const oldEvent = new EventCalendarAdapter().icsEventToEventCalendarEvent(event, CAL, EVENT_URL);
  const moved: EventCalendarEvent = { ...oldEvent, start: "2026-12-10T11:00:00.000" };
  return { event: moved, oldEvent, revert: vi.fn() } as unknown as EventCalendarEventDropInfo;
};

beforeEach(() => vi.mocked(addErrorToast).mockClear());

describe("useSchedulerHandlers and a refused write", () => {
  it("keeps the status of a refused save", async () => {
    const hook = render(service(refused));

    const error = await hook.current
      .handleModalSave(event, CAL, "all", event)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DavCallError);
    expect(error).toMatchObject({ status: 403 });
  });

  it("keeps the status of a refused read after a 412", async () => {
    const hook = render(service({ success: false, error: "Stale", status: 412 }, refused));

    const error = await hook.current.handleModalDelete(event, CAL).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DavCallError);
    expect(error).toMatchObject({ status: 403 });
  });

  it("shows the forbidden message and moves the event back for a refused drag", async () => {
    const hook = render(service(refused));
    const info = dropInfo();

    await act(() => hook.current.handleEventDrop(info));

    expect(addErrorToast).toHaveBeenCalledWith("api.error.forbidden");
    expect(info.revert).toHaveBeenCalled();
  });
});
