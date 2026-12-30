import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";

import type { GroupSuggestion, PersonSuggestion } from "@/features/contacts/types";
import { AttendeesInput } from "../AttendeesInput";
import type { GroupAttendees } from "../hooks/useGroupAttendees";

import type { IcsAttendee } from "ts-ics";

const alice: PersonSuggestion = {
  kind: "individual",
  email: "alice@example.com",
  full_name: "Alice",
  invitation_name: "",
};
const allStaff: GroupSuggestion = {
  kind: "group",
  id: "all-staff",
  name: "All Staff",
  email: "",
  members_count: 300,
};

vi.mock("@/features/contacts/hooks/useContactSearch", () => ({
  useContactSearch: () => ({ data: [alice, allStaff], isLoading: false, isStale: false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const groups: GroupAttendees = {
  pending: [],
  failed: [],
  add: vi.fn(),
  cancel: vi.fn(),
  cancelAll: vi.fn(),
  dismiss: vi.fn(),
};

const i18n = createInstance();
await i18n.init({ lng: "en", resources: {} });

const render = (attendees: IcsAttendee[], onChange = vi.fn()) =>
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CunninghamProvider>
          <AttendeesInput attendees={attendees} onChange={onChange} groups={groups} />
        </CunninghamProvider>
      </I18nextProvider>,
    ),
  );

const input = () => container.querySelector("input")!;

const type = (value: string) =>
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });

const press = (key: string) =>
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

describe("AttendeesInput", () => {
  it("clears the invalid address error when picking a group", () => {
    render([]);
    type("All Staff");
    press("Enter");
    expect(container.textContent).toContain("calendar.attendees.invalidEmail");

    press("ArrowUp");
    press("Enter");

    expect(groups.add).toHaveBeenCalledWith(allStaff);
    expect(input().value).toBe("");
    expect(container.textContent).not.toContain("calendar.attendees.invalidEmail");
  });

  it("does not pick another suggestion when the highlighted one goes away", () => {
    const onChange = vi.fn();
    render([], onChange);
    type("al");
    press("ArrowDown");
    expect(container.querySelector("[aria-selected=true]")?.textContent).toContain("Alice");

    // A group that was pending adds Alice: she leaves the suggestions.
    render([{ email: "alice@example.com" } as IcsAttendee], onChange);
    press("Enter");

    expect(groups.add).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes the open suggestions on Escape, and keeps the key from the modal", () => {
    const onModalKeyDown = vi.fn();
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <CunninghamProvider>
            <div onKeyDown={onModalKeyDown}>
              <AttendeesInput attendees={[]} onChange={vi.fn()} groups={groups} />
            </div>
          </CunninghamProvider>
        </I18nextProvider>,
      ),
    );
    type("al");
    expect(container.querySelector("[role=listbox]")).not.toBeNull();

    press("Escape");
    expect(container.querySelector("[role=listbox]")).toBeNull();
    expect(onModalKeyDown).not.toHaveBeenCalled();

    // With no suggestions open, Escape still reaches the modal.
    press("Escape");
    expect(onModalKeyDown).toHaveBeenCalledTimes(1);
  });

  it("shows the groups of a read-only event without their buttons", () => {
    const pendingGroup = { ...allStaff, id: "pending", name: "Pending" };
    const failedGroup = { ...allStaff, id: "failed", name: "Failed" };
    const withGroups: GroupAttendees = {
      ...groups,
      pending: [pendingGroup],
      failed: [{ group: failedGroup, error: "calendar.attendees.groupUnavailable" }],
    };
    const renderGroups = (readOnly: boolean) =>
      act(() =>
        root.render(
          <I18nextProvider i18n={i18n}>
            <CunninghamProvider>
              <AttendeesInput
                attendees={[]}
                onChange={vi.fn()}
                groups={withGroups}
                readOnly={readOnly}
              />
            </CunninghamProvider>
          </I18nextProvider>,
        ),
      );
    const pillButtons = () => container.querySelectorAll(".attendees-input__pill button").length;

    renderGroups(false);
    expect(pillButtons()).toBe(3);

    renderGroups(true);
    expect(container.textContent).toContain("Pending");
    expect(container.textContent).toContain("Failed");
    expect(pillButtons()).toBe(0);
  });
});
