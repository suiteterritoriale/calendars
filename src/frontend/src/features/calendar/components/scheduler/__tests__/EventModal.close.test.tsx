import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";

import type { IcsEvent } from "ts-ics";
import type { CalDavCalendar } from "@/features/calendar/services/dav/types/caldav-service";
import type { EventCalendarAdapter } from "@/features/calendar/services/event-calendar/EventCalendarAdapter";
import { EventModal } from "../EventModal";

const own = {
  url: "http://localhost/caldav/calendars/users/me/own/",
  displayName: "Own",
} as CalDavCalendar;

// The hooks give the same values at each render, as the real hooks do:
// the form resets itself when one of them changes.
const stable = vi.hoisted(() => ({
  auth: { user: { email: "me@example.com", full_name: "Me" } },
  context: { hiddenCalendars: [], visibleCalendarUrls: new Set<string>() },
  resources: { resources: [] },
  search: {
    data: [{ kind: "person", email: "alice@example.com", name: "Alice" }],
    isLoading: false,
    isStale: false,
  },
  config: { config: {} },
}));

vi.mock("@/features/auth/Auth", () => ({ useAuth: () => stable.auth }));
vi.mock("@/features/calendar/contexts", () => ({ useCalendarContext: () => stable.context }));
vi.mock("@/features/resources/api/useResourcePrincipals", () => ({
  useResourcePrincipals: () => stable.resources,
}));
vi.mock("@/features/contacts/hooks/useContactSearch", () => ({
  useContactSearch: () => stable.search,
}));
vi.mock("@/features/config/ConfigProvider", () => ({ useConfig: () => stable.config }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useFeatureFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useFeatureFlag")>()),
  useFeatureFlag: () => false,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The user organizes this meeting in their own calendar.
const meeting: Partial<IcsEvent> = {
  uid: "uid-1",
  summary: "Team meeting",
  start: { date: new Date(2026, 11, 10, 10) },
  end: { date: new Date(2026, 11, 10, 11) },
  organizer: { email: "me@example.com" },
  attendees: [{ email: "guest@example.com", partstat: "NEEDS-ACTION" }],
};

const adapter = { getTimezoneOffset: () => "+0000" } as unknown as EventCalendarAdapter;

let root: Root;
let container: HTMLElement;
let onClose = vi.fn<() => void>();
let onSave = vi.fn(async (_event: IcsEvent, _calendarUrl: string) => {});
let onRespond = vi.fn(async () => true);

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onClose = vi.fn<() => void>();
  onSave = vi.fn(async (_event: IcsEvent, _calendarUrl: string) => {});
  onRespond = vi.fn(async () => true);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// The user is a guest of this one, in their own calendar.
const invitation: Partial<IcsEvent> = {
  ...meeting,
  organizer: { email: "owner@example.com" },
  attendees: [{ email: "me@example.com", partstat: "NEEDS-ACTION" }],
};

const renderModal = async (event = meeting, calendarUrl = own.url, isOpen = true) => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: {} });
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CunninghamProvider>
          <EventModal
            isOpen={isOpen}
            mode="edit"
            event={event}
            calendarUrl={calendarUrl}
            calendars={[own]}
            adapter={adapter}
            onSave={onSave}
            onDelete={vi.fn()}
            onRespondToInvitation={onRespond}
            onClose={onClose}
          />
        </CunninghamProvider>
      </I18nextProvider>,
    ),
  );
};

const button = (label: string) =>
  Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
const click = async (label: string) => {
  const target = button(label);
  expect(target).toBeDefined();
  await act(async () => target!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
};
const titleInput = () =>
  document.body.querySelector<HTMLInputElement>(".event-modal__content input")!;
const attendeesInput = () =>
  document.body.querySelector<HTMLInputElement>(".attendees-input__field input")!;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const pressEscape = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
    );
  });
const addAttendee = (email: string) => {
  type(attendeesInput(), email);
  act(() => {
    attendeesInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
};
const toggleAttendees = async () => {
  const pill = Array.from(document.body.querySelectorAll(".section-pill")).find(
    (b) => b.querySelector(".section-pill__label")?.textContent === "calendar.event.attendees",
  );
  expect(pill).toBeDefined();
  await act(async () => pill!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
};
const discardPrompt = () => document.body.textContent?.includes("calendar.event.discardTitle");

describe("EventModal close", () => {
  it("closes at once when the user changed nothing", async () => {
    await renderModal();

    await click("calendar.event.cancel");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBe(false);
  });

  it("closes at once when the form picked the default calendar", async () => {
    await renderModal({ start: meeting.start, end: meeting.end }, "");

    await click("calendar.event.cancel");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBe(false);
  });

  it("closes at once when the user undid the change", async () => {
    await renderModal();
    type(titleInput(), "Other title");
    type(titleInput(), "Team meeting");

    await click("calendar.event.cancel");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before it loses a change, and keeps the form on Keep editing", async () => {
    await renderModal();
    type(titleInput(), "Other title");

    await click("calendar.event.cancel");
    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);

    await click("calendar.event.keepEditing");
    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(false);
    expect(titleInput().value).toBe("Other title");
  });

  it("closes on Discard", async () => {
    await renderModal();
    type(titleInput(), "Other title");
    await click("calendar.event.cancel");

    await click("calendar.event.discard");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks on Escape when the user changed the event", async () => {
    await renderModal();
    type(titleInput(), "Other title");

    pressEscape(titleInput());

    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("closes only the attendee suggestions on Escape", async () => {
    await renderModal();
    type(attendeesInput(), "al");
    expect(document.body.querySelector(".attendees-input__suggestions")).not.toBeNull();

    pressEscape(attendeesInput());

    expect(document.body.querySelector(".attendees-input__suggestions")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(false);
  });

  it("closes without asking after the user answers the invitation", async () => {
    await renderModal(invitation);

    await click("calendar.event.accept");
    expect(onRespond).toHaveBeenCalledTimes(1);
    await click("calendar.event.cancel");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBe(false);
  });

  it("asks when a guest who answered is removed and added again", async () => {
    await renderModal({
      ...meeting,
      attendees: [{ email: "guest@example.com", partstat: "ACCEPTED" }],
    });
    await act(async () =>
      document.body
        .querySelector(".attendees-input__pill-remove")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    type(attendeesInput(), "guest@example.com");
    act(() => {
      attendeesInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.body.textContent).toContain("guest@example.com");

    await click("calendar.event.cancel");

    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("asks on Escape when the attendee field holds addresses", async () => {
    await renderModal();
    type(attendeesInput(), "one@example.com, two@example.com");

    pressEscape(attendeesInput());

    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("asks on Escape after the suggestions of a typed address close", async () => {
    await renderModal();
    type(attendeesInput(), "alice@example.com");
    pressEscape(attendeesInput());
    expect(onClose).not.toHaveBeenCalled();

    pressEscape(attendeesInput());

    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("keeps the attendee section open while its field holds text", async () => {
    await renderModal();
    type(attendeesInput(), "one@example.com, two@example.com");

    await toggleAttendees();

    expect(attendeesInput().value).toBe("one@example.com, two@example.com");
    expect(button("calendar.event.save")?.disabled).toBe(false);
    await click("calendar.event.save");
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(attendeesInput());
    expect(document.body.textContent).toContain("calendar.attendees.pendingAddress");
    await click("calendar.event.cancel");
    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("checks a pending address on Enter in the title and saves after confirmation", async () => {
    await renderModal();
    type(attendeesInput(), "alice@example.com");
    expect(button("calendar.event.save")?.disabled).toBe(false);
    expect(document.body.textContent).not.toContain("calendar.attendees.pendingAddress");

    const enter = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    act(() => {
      titleInput().dispatchEvent(enter());
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(attendeesInput());
    expect(document.body.querySelector(".attendees-input__suggestions")).toBeNull();
    expect(document.body.textContent).toContain("calendar.attendees.pendingAddress");

    act(() => {
      attendeesInput().dispatchEvent(enter());
    });
    expect(document.body.textContent).not.toContain("calendar.attendees.pendingAddress");
    await click("calendar.event.save");
    expect(onSave.mock.calls[0][0].attendees).toContainEqual(
      expect.objectContaining({ email: "alice@example.com" }),
    );
  });

  it("focuses an invalid draft on Save and clears the error when edited", async () => {
    await renderModal();
    type(attendeesInput(), "ali");
    expect(document.body.querySelector(".attendees-input__suggestions")).not.toBeNull();

    await click("calendar.event.save");

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(attendeesInput());
    expect(document.body.querySelector(".attendees-input__suggestions")).toBeNull();
    expect(document.body.textContent).toContain("calendar.attendees.invalidEmail");

    type(attendeesInput(), "");
    expect(document.body.textContent).not.toContain("calendar.attendees.invalidEmail");
    await click("calendar.event.save");
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("folds the attendee section once its field is empty", async () => {
    await renderModal();
    type(attendeesInput(), "one@example.com, two@example.com");
    type(attendeesInput(), "");

    await toggleAttendees();

    expect(document.body.querySelector(".attendees-input__field")).toBeNull();
    expect(button("calendar.event.save")?.disabled).toBe(false);
  });

  it("closes on Escape when the attendee field holds a search", async () => {
    await renderModal();
    type(attendeesInput(), "al");
    pressEscape(attendeesInput());
    expect(onClose).not.toHaveBeenCalled();

    pressEscape(attendeesInput());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBe(false);
  });

  it("asks when an optional guest is removed and added again", async () => {
    await renderModal({
      ...meeting,
      attendees: [{ email: "guest@example.com", role: "OPT-PARTICIPANT" }],
    });
    await act(async () =>
      document.body
        .querySelector(".attendees-input__pill-remove")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    addAttendee("guest@example.com");

    await click("calendar.event.cancel");

    expect(onClose).not.toHaveBeenCalled();
    expect(discardPrompt()).toBe(true);
  });

  it("forgets the discarded attendees when the event opens again", async () => {
    const alone: Partial<IcsEvent> = { ...meeting, attendees: undefined };
    await renderModal(alone);
    await toggleAttendees();
    addAttendee("alice@example.com");
    await click("calendar.event.cancel");
    await click("calendar.event.discard");
    expect(onClose).toHaveBeenCalledTimes(1);

    await renderModal(alone, own.url, false);
    await renderModal({ ...alone });
    type(titleInput(), "Other title");
    await click("calendar.event.save");

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].attendees ?? []).toEqual([]);
  });

  it("closes without asking after a save", async () => {
    await renderModal();
    type(titleInput(), "Other title");

    await click("calendar.event.save");

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(discardPrompt()).toBe(false);
  });
});
