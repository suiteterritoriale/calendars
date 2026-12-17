import { act, useState } from "react";

import { fetchGroupMembers } from "@/features/contacts/api/fetchGroupMembers";
import type { GroupSuggestion, PersonSuggestion } from "@/features/contacts/types";
import { renderHook } from "../../../calendar-list/hooks/__tests__/render-hook";
import { useGroupAttendees } from "../useGroupAttendees";

import type { IcsAttendee } from "ts-ics";

vi.mock("@/features/contacts/api/fetchGroupMembers", () => ({ fetchGroupMembers: vi.fn() }));

const group: GroupSuggestion = {
  kind: "group",
  id: "g1",
  name: "Team",
  email: "",
  members_count: 2,
};

const member = (email: string): PersonSuggestion => ({
  kind: "user",
  id: email,
  email,
  full_name: email.split("@")[0],
});

const deferMembers = () => {
  let resolve!: (members: PersonSuggestion[]) => void;
  let reject!: () => void;
  vi.mocked(fetchGroupMembers).mockReturnValueOnce(
    new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    }),
  );
  return { resolve, reject };
};

const render = () =>
  renderHook(() => {
    const [attendees, setAttendees] = useState<IcsAttendee[]>([]);
    const groups = useGroupAttendees(attendees, setAttendees, "organizer@example.com");
    return { attendees, setAttendees, groups };
  });

describe("useGroupAttendees", () => {
  it("keeps a group pending until its members arrive", async () => {
    const request = deferMembers();
    const hook = render();

    act(() => hook.current.groups.add(group));
    expect(hook.current.groups.pending).toEqual([group]);

    await act(async () => request.resolve([member("a@example.com"), member("B@example.com")]));

    expect(hook.current.groups.pending).toEqual([]);
    expect(hook.current.attendees.map((a) => a.email)).toEqual(["a@example.com", "b@example.com"]);
  });

  it("adds the members to the attendees of the time of the answer", async () => {
    const request = deferMembers();
    const hook = render();

    act(() => hook.current.groups.add(group));
    act(() => hook.current.setAttendees([{ email: "c@example.com" } as IcsAttendee]));
    await act(async () => request.resolve([member("a@example.com")]));

    expect(hook.current.attendees.map((a) => a.email)).toEqual(["c@example.com", "a@example.com"]);
  });

  it("adds nothing for a canceled group", async () => {
    const request = deferMembers();
    const hook = render();

    act(() => hook.current.groups.add(group));
    act(() => hook.current.groups.cancel(group.id));
    expect(hook.current.groups.pending).toEqual([]);

    await act(async () => request.resolve([member("a@example.com")]));

    expect(hook.current.attendees).toEqual([]);
  });

  it("ignores the answer of a canceled request after a new pick of the group", async () => {
    const first = deferMembers();
    const second = deferMembers();
    const hook = render();

    act(() => hook.current.groups.add(group));
    act(() => hook.current.groups.cancel(group.id));
    act(() => hook.current.groups.add(group));
    await act(async () => first.resolve([member("old@example.com")]));

    expect(hook.current.attendees).toEqual([]);
    expect(hook.current.groups.pending).toEqual([group]);

    await act(async () => second.resolve([member("new@example.com")]));

    expect(hook.current.attendees.map((a) => a.email)).toEqual(["new@example.com"]);
    expect(hook.current.groups.pending).toEqual([]);
  });

  it("reports an error when the members are not available", async () => {
    const request = deferMembers();
    const hook = render();

    act(() => hook.current.groups.add(group));
    await act(async () => request.reject());

    expect(hook.current.groups.pending).toEqual([]);
    expect(hook.current.groups.error).toBe("calendar.attendees.groupUnavailable");
  });
});
