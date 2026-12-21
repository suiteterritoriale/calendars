import { useCallback, useEffect, useRef, useState } from "react";
import { APIError } from "@/features/api/APIError";
import { fetchGroupMembers } from "@/features/contacts/api/fetchGroupMembers";
import type { GroupSuggestion } from "@/features/contacts/types";
import { addPeople } from "../attendees-utils";

import type { IcsAttendee } from "ts-ics";

export interface FailedGroup {
  group: GroupSuggestion;
  /** The translation key of the error. It takes the name of the group. */
  error: string;
}

export interface GroupAttendees {
  /** The groups whose members are not added yet. */
  pending: GroupSuggestion[];
  /** The groups whose members could not be added, until the user dismisses them. */
  failed: FailedGroup[];
  add: (group: GroupSuggestion) => void;
  cancel: (groupId: string) => void;
  cancelAll: () => void;
  dismiss: (groupId: string) => void;
}

/**
 * Add the members of a group as attendees. The members come after a
 * request, so a group stays pending until the request ends or the user
 * cancels it. A group that fails stays until the user dismisses it or
 * picks it again, so the invitation does not miss it unseen. The state
 * lives with the event, not with the attendee field, so a pending group
 * stays when the field closes.
 */
export function useGroupAttendees(
  attendees: IcsAttendee[],
  setAttendees: (attendees: IcsAttendee[]) => void,
  organizerEmail?: string,
): GroupAttendees {
  const [pending, setPending] = useState<GroupSuggestion[]>([]);
  const [failed, setFailed] = useState<FailedGroup[]>([]);
  // Each request has its own token. After a cancel and a new pick of the
  // same group, the answer of the first request must change nothing.
  const requests = useRef(new Map<string, symbol>());

  // The request ends after other changes to the attendees. It must add
  // the members to the list of that time, not to an old one.
  const latest = useRef({ attendees, setAttendees, organizerEmail });
  useEffect(() => {
    latest.current = { attendees, setAttendees, organizerEmail };
  });

  const dismiss = useCallback((groupId: string) => {
    setFailed((groups) => groups.filter((f) => f.group.id !== groupId));
  }, []);

  const fail = useCallback((group: GroupSuggestion, error: string) => {
    setFailed((groups) => [...groups.filter((f) => f.group.id !== group.id), { group, error }]);
  }, []);

  const cancel = useCallback((groupId: string) => {
    if (!requests.current.delete(groupId)) return;
    setPending((groups) => groups.filter((g) => g.id !== groupId));
  }, []);

  // Ends the request. Returns false when the request is no longer current.
  const end = useCallback(
    (groupId: string, token: symbol) => {
      if (requests.current.get(groupId) !== token) return false;
      cancel(groupId);
      return true;
    },
    [cancel],
  );

  const add = useCallback(
    async (group: GroupSuggestion) => {
      if (requests.current.has(group.id)) return;
      const token = Symbol(group.id);
      requests.current.set(group.id, token);
      setPending((groups) => [...groups, group]);
      dismiss(group.id);

      let members;
      try {
        members = await fetchGroupMembers(group.id);
      } catch (e) {
        if (!end(group.id, token)) return;
        const tooLarge = e instanceof APIError && e.code === 422;
        fail(
          group,
          tooLarge ? "calendar.attendees.groupTooLarge" : "calendar.attendees.groupUnavailable",
        );
        return;
      }
      if (!end(group.id, token)) return;
      if (members.length === 0) {
        fail(group, "calendar.attendees.groupEmpty");
        return;
      }

      const current = latest.current;
      const next = addPeople(
        current.attendees,
        members.map(({ email, invitation_name }) => ({
          email: email.toLowerCase(),
          name: invitation_name,
        })),
        current.organizerEmail,
      );
      if (next === current.attendees) return;
      // Two groups can answer before the next render.
      current.attendees = next;
      current.setAttendees(next);
    },
    [end, dismiss, fail],
  );

  const cancelAll = useCallback(() => {
    requests.current.clear();
    setPending([]);
    setFailed([]);
  }, []);

  return {
    pending,
    failed,
    add: (group) => void add(group),
    cancel,
    cancelAll,
    dismiss,
  };
}
