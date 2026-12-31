import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";

import type { IcsEvent } from "ts-ics";
import type { CalDavCalendar } from "@/features/calendar/services/dav/types/caldav-service";
import type { EventCalendarAdapter } from "@/features/calendar/services/event-calendar/EventCalendarAdapter";
import type { ResourcePrincipal } from "@/features/resources/api/useResourcePrincipals";
import { addToast } from "@/features/ui/components/toaster/Toaster";
import { DavCallError } from "@/features/calendar/services/dav/caldav-helpers";
import { EventModal } from "../EventModal";

const shared = {
  url: "http://localhost/caldav/calendars/users/me/shared/",
  displayName: "Shared",
  readOnly: true,
} as CalDavCalendar;
const own = {
  url: "http://localhost/caldav/calendars/users/me/own/",
  displayName: "Own",
} as CalDavCalendar;

// The hooks give the same values at each render, as the real hooks do:
// the form resets itself when one of them changes.
const stable = vi.hoisted(() => ({
  auth: { user: { email: "guest@example.com", full_name: "Guest" } },
  context: { hiddenCalendars: [], visibleCalendarUrls: new Set<string>() },
  resources: { resources: [] as ResourcePrincipal[] },
  search: { data: [], isLoading: false, isStale: false },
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
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addToast: vi.fn(),
  ToasterItem: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/useFeatureFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useFeatureFlag")>()),
  useFeatureFlag: () => false,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The user is a guest of a meeting that another user organizes.
const meeting: Partial<IcsEvent> = {
  uid: "uid-1",
  summary: "Team meeting",
  start: { date: new Date(2026, 11, 10, 10) },
  end: { date: new Date(2026, 11, 10, 11) },
  organizer: { email: "owner@example.com" },
  attendees: [{ email: "guest@example.com", partstat: "NEEDS-ACTION" }],
  url: "https://visio.example.com/room",
};

// A custom recurrence shows the number fields and the buttons of the editor.
const recurring: Partial<IcsEvent> = {
  ...meeting,
  description: "Room 4, call +33 1 23 45 67 89",
  recurrenceRule: { frequency: "WEEKLY", interval: 2, count: 5 },
};

// The user organizes this one.
const organized: Partial<IcsEvent> = {
  ...meeting,
  organizer: { email: "guest@example.com" },
  attendees: [{ email: "other@example.com", partstat: "NEEDS-ACTION" }],
};

const adapter = { getTimezoneOffset: () => "+0000" } as unknown as EventCalendarAdapter;

const onSave = vi.fn();

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  onSave.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const renderModal = async (
  calendarUrl: string,
  event = meeting,
  calendars = [own, shared],
  mode: "create" | "edit" = "edit",
) => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: {} });
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CunninghamProvider>
          <EventModal
            isOpen
            mode={mode}
            event={event}
            calendarUrl={calendarUrl}
            calendars={calendars}
            adapter={adapter}
            onSave={onSave}
            onDelete={vi.fn()}
            onRespondToInvitation={vi.fn()}
            onClose={vi.fn()}
          />
        </CunninghamProvider>
      </I18nextProvider>,
    ),
  );
};

const buttonLabels = () =>
  Array.from(document.body.querySelectorAll("button")).map((b) => b.textContent?.trim());
const visioLink = () => document.body.querySelector('a[href="https://visio.example.com/room"]');
const button = (label: string) => document.body.querySelector(`button[aria-label="${label}"]`);
const visioInput = () =>
  document.body.querySelector(
    'input[placeholder="calendar.event.sections.customVisioPlaceholder"]',
  );
const titleInput = () =>
  document.body.querySelector<HTMLInputElement>('input[value="Team meeting"]');
const descriptionField = () => document.body.querySelector<HTMLTextAreaElement>("textarea");

describe("EventModal of a read-only calendar", () => {
  it("opens the event as a view", async () => {
    await renderModal(shared.url);

    expect(document.body.textContent).toContain("calendar.event.viewTitle");
    expect(document.body.textContent).not.toContain("calendar.event.editTitle");
  });

  it("keeps the text fields read-only, not disabled, so that their text can be copied", async () => {
    await renderModal(shared.url, recurring);

    for (const field of [titleInput(), descriptionField()]) {
      expect(field?.readOnly).toBe(true);
      expect(field?.matches(":disabled")).toBe(false);
    }
  });

  it("lets no field or button of the form change the event", async () => {
    await renderModal(shared.url, recurring);

    const controls = Array.from(
      document.body.querySelectorAll<HTMLInputElement>(
        ".event-modal__content :is(input:not([type=hidden]), textarea, select, button)",
      ),
    );
    expect(controls.length).toBeGreaterThan(10);
    const editable = controls.filter((c) => !c.matches(":disabled") && !c.readOnly);
    expect(editable.map((c) => c.outerHTML)).toEqual([]);
  });

  it("offers only Close: no save, delete, answer or section buttons", async () => {
    await renderModal(shared.url);

    const labels = buttonLabels();
    expect(labels).toContain("calendar.event.close");
    expect(labels).not.toContain("calendar.event.save");
    expect(labels).not.toContain("calendar.event.delete");
    expect(labels).not.toContain("calendar.event.cancel");
    expect(labels).not.toContain("calendar.event.accept");
    expect(labels).not.toContain("calendar.event.maybe");
    expect(labels).not.toContain("calendar.event.decline");
    expect(document.body.querySelector(".section-pill")).toBeNull();
  });

  it("shows the answer of the user without the answer buttons", async () => {
    await renderModal(shared.url);

    expect(document.body.querySelector(".invitation-response__status")).not.toBeNull();
    expect(document.body.querySelector(".invitation-response__actions")).toBeNull();
  });

  it("shows the notice of a cancelled meeting", async () => {
    await renderModal(shared.url, { ...meeting, status: "CANCELLED" });

    expect(document.body.textContent).toContain("calendar.event.cancelledNotice");
  });

  it("shows the attendees without the invite field and the remove buttons", async () => {
    await renderModal(shared.url);

    expect(document.body.textContent).toContain("guest@example.com");
    expect(document.body.querySelector(".attendees-input__field")).toBeNull();
    expect(document.body.querySelector(".attendees-input__pill-remove")).toBeNull();
  });

  it("shows the visio link without its edit and remove buttons", async () => {
    await renderModal(shared.url);

    expect(visioLink()).not.toBeNull();
    expect(button("calendar.event.sections.editVisio")).toBeNull();
    expect(button("calendar.event.sections.removeVisio")).toBeNull();
  });

  it("shows the visio link again when the calendar becomes read-only", async () => {
    await renderModal(own.url);
    act(() =>
      button("calendar.event.sections.editVisio")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      ),
    );
    expect(visioLink()).toBeNull();

    await renderModal(own.url, meeting, [{ ...own, readOnly: true }, shared]);

    expect(visioLink()).not.toBeNull();
    expect(button("calendar.event.sections.cancelCustomVisio")).toBeNull();
  });

  it("hides an empty visio section when the calendar becomes read-only", async () => {
    await renderModal(own.url);
    act(() =>
      button("calendar.event.sections.removeVisio")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      ),
    );
    expect(visioInput()).not.toBeNull();

    await renderModal(own.url, meeting, [{ ...own, readOnly: true }, shared]);

    expect(visioLink()).toBeNull();
    expect(visioInput()).toBeNull();
  });

  it("hides the guest list setting from the organizer", async () => {
    await renderModal(shared.url, organized);

    expect(document.body.querySelector(".guest-list-setting")).toBeNull();
  });
});

describe("EventModal of a writable calendar", () => {
  it("shows the forbidden message when the server refuses the save", async () => {
    onSave.mockRejectedValueOnce(new DavCallError("Forbidden", 403));
    await renderModal(own.url, organized);

    const save = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "calendar.event.save",
    );
    await act(async () => save?.click());

    const toast = vi.mocked(addToast).mock.calls.at(-1)?.[0] as { props: { children: string } };
    expect(toast.props.children).toBe("api.error.forbidden");
  });

  it("does not save to a calendar that the picker does not offer", async () => {
    await renderModal(shared.url, meeting, [shared], "create");

    const save = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "calendar.event.save",
    );
    expect(save?.disabled).toBe(true);
  });

  it("does not save when the calendar becomes read-only during the recurring prompt", async () => {
    const weekly = { ...organized, recurrenceRule: { frequency: "WEEKLY" as const } };
    await renderModal(own.url, weekly);
    const saveButtons = () =>
      Array.from(document.body.querySelectorAll("button")).filter(
        (b) => b.textContent?.trim() === "calendar.event.save",
      );
    await act(async () => saveButtons()[0]?.click());

    await renderModal(own.url, weekly, [{ ...own, readOnly: true }, shared]);
    await act(async () => saveButtons().at(-1)?.click());

    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not offer a read-only calendar as the destination", async () => {
    await renderModal(own.url);

    const toggle = document.body.querySelector<HTMLElement>(".c__select__wrapper");
    act(() => toggle?.click());
    const options = Array.from(document.body.querySelectorAll(".c__select__menu__item")).map(
      (o) => o.textContent,
    );

    expect(options).toEqual(["Own"]);
  });

  it("keeps the edit form, the actions and the answer buttons", async () => {
    await renderModal(own.url);

    expect(document.body.textContent).toContain("calendar.event.editTitle");
    expect(titleInput()?.matches(":disabled")).toBe(false);
    expect(titleInput()?.readOnly).toBe(false);
    const labels = buttonLabels();
    expect(labels).toContain("calendar.event.save");
    expect(labels).toContain("calendar.event.delete");
    expect(document.body.querySelector(".invitation-response")).not.toBeNull();
    expect(document.body.querySelector(".attendees-input__field")).not.toBeNull();
    expect(visioLink()).not.toBeNull();
    expect(button("calendar.event.sections.editVisio")).not.toBeNull();
    expect(button("calendar.event.sections.removeVisio")).not.toBeNull();
  });

  it("shows the answer of each room to the organizer only", async () => {
    stable.resources.resources = ["ACCEPTED", "DECLINED"].map((name) => ({
      id: name,
      name,
      email: `${name.toLowerCase()}@resource.invalid`,
      resourceType: "ROOM",
    }));
    const attendees: IcsEvent["attendees"] = [
      { email: "accepted@resource.invalid", partstat: "ACCEPTED" },
      { email: "declined@resource.invalid", partstat: "DECLINED" },
    ];
    const pills = () =>
      Array.from(document.body.querySelectorAll(".attendees-input__pill"))
        .filter((pill) => !pill.textContent?.includes("@"))
        .map((pill) => [pill.textContent, pill.className]);

    await renderModal(own.url, { ...organized, attendees });
    expect(pills()).toEqual([
      ["ACCEPTED", expect.stringContaining("success")],
      ["DECLINED", expect.stringContaining("danger")],
    ]);

    await renderModal(own.url, {
      ...meeting,
      attendees: [...meeting.attendees!, ...attendees],
    });
    expect(pills()).toEqual([
      ["ACCEPTED", expect.stringContaining("neutral")],
      ["DECLINED", expect.stringContaining("neutral")],
    ]);
    stable.resources.resources = [];
  });

  it("shows the guest list setting to the organizer", async () => {
    await renderModal(own.url, organized);

    expect(document.body.querySelector(".guest-list-setting")).not.toBeNull();
  });
});
