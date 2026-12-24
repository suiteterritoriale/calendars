/**
 * A write that the server refuses with a 403 tells the user that they
 * cannot change the calendar, not that an unexpected error occurred.
 */
import { act } from "react";
import type { IcsEvent } from "ts-ics";

import { addErrorToast } from "@/features/ui/components/toaster/Toaster";
import { DavCallError } from "../../../../services/dav/caldav-helpers";
import { EventCalendarAdapter } from "../../../../services/dav/EventCalendarAdapter";
import type { CalDavService } from "../../../../services/dav/CalDavService";
import type {
  EventCalendarEvent,
  EventCalendarEventDropInfo,
} from "../../../../services/dav/types/event-calendar";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { writeErrorKey } from "../../utils/writeError";
import { useSchedulerHandlers } from "../useSchedulerHandlers";

vi.mock("@/features/auth/Auth", () => ({
  useAuth: () => ({ user: { email: "guest@x.test" } }),
}));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

const CAL = "http://srv/cal/A/";
const EVENT_URL = `${CAL}evt.ics`;
const refused = { success: false, error: "Forbidden", status: 403 };
const failed = { success: false, error: "Server error", status: 500 };

const event: IcsEvent = {
  uid: "evt",
  stamp: { date: new Date(Date.UTC(2026, 11, 1)) },
  start: { date: new Date(Date.UTC(2026, 11, 10, 9)) },
  end: { date: new Date(Date.UTC(2026, 11, 10, 10)) },
  summary: "Meeting",
};

const weekly: IcsEvent = { ...event, recurrenceRule: { frequency: "WEEKLY" } };

const stored = (events: IcsEvent[]) => ({
  success: true,
  data: { url: EVENT_URL, etag: '"e"', data: { events } },
});

const service = (result: object, fetched: object = stored([event])) => ({
  fetchEvent: vi.fn(async () => fetched),
  updateEvent: vi.fn(async () => result),
  respondToInvitation: vi.fn(async () => result),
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

const dropInfo = (dropped = event) => {
  const oldEvent = new EventCalendarAdapter().icsEventToEventCalendarEvent(dropped, CAL, EVENT_URL);
  const moved: EventCalendarEvent = { ...oldEvent, start: "2026-12-10T11:00:00.000" };
  return { event: moved, oldEvent, revert: vi.fn() } as unknown as EventCalendarEventDropInfo;
};

beforeEach(() => vi.mocked(addErrorToast).mockClear());

describe("useSchedulerHandlers and a refused write", () => {
  it("gives the modal the forbidden message for a refused save", async () => {
    const hook = render(service(refused));

    const error = await hook.current.handleModalSave(event, CAL, "all").catch((e: unknown) => e);

    expect(writeErrorKey(error, "api.error.unexpected")).toBe("api.error.forbidden");
  });

  it("keeps the unexpected message for another failure", async () => {
    const hook = render(service(failed));

    const error = await hook.current.handleModalSave(event, CAL, "all").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DavCallError);
    expect(writeErrorKey(error, "api.error.unexpected")).toBe("api.error.unexpected");
  });

  it("gives the modal the forbidden message when the read before a split is refused", async () => {
    const hook = render(service(stored([weekly]), refused));

    const error = await hook.current
      .handleModalSave(weekly, CAL, "future")
      .catch((e: unknown) => e);

    expect(writeErrorKey(error, "api.error.unexpected")).toBe("api.error.forbidden");
  });

  it("shows the forbidden message when the read before a series drag is refused", async () => {
    const hook = render(service(stored([weekly]), refused));
    const info = dropInfo(weekly);

    await act(() => hook.current.handleEventDrop(info));
    await act(() => hook.current.handlePendingRecurringConfirm("all"));

    expect(addErrorToast).toHaveBeenCalledWith("api.error.forbidden");
    expect(info.revert).toHaveBeenCalled();
  });

  it("shows the forbidden message and moves the event back for a refused drag", async () => {
    const hook = render(service(refused));
    const info = dropInfo();

    await act(() => hook.current.handleEventDrop(info));

    expect(addErrorToast).toHaveBeenCalledWith("api.error.forbidden");
    expect(info.revert).toHaveBeenCalled();
  });

  it("shows the forbidden message for a refused answer", async () => {
    const hook = render(service(refused));

    await act(() => hook.current.handleRespondToInvitation(event, "ACCEPTED"));

    expect(addErrorToast).toHaveBeenCalledWith("api.error.forbidden");
  });
});
