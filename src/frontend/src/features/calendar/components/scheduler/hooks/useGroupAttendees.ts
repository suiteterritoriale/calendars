import { useCallback, useEffect, useRef, useState } from "react";
import { fetchGroupMembers } from "@/features/contacts/api/fetchGroupMembers";
import type { GroupSuggestion } from "@/features/contacts/types";
import { addPeople } from "../attendees-utils";

import type { IcsAttendee } from "ts-ics";

export interface GroupAttendees {
  /** The groups whose members are not added yet. */
  pending: GroupSuggestion[];
  /** The translation key of the last error, or null. */
  error: string | null;
  add: (group: GroupSuggestion) => void;
  cancel: (groupId: string) => void;
  cancelAll: () => void;
  clearError: () => void;
}

/**
 * Add the members of a group as attendees. The members come after a
 * request, so a group stays pending until the request ends or the user
 * cancels it. The state lives with the event, not with the attendee
 * field, so a pending group stays when the field closes.
 */
export function useGroupAttendees(
  attendees: IcsAttendee[],
  setAttendees: (attendees: IcsAttendee[]) => void,
  organizerEmail?: string,
): GroupAttendees {
  const [pending, setPending] = useState<GroupSuggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const pendingIds = useRef(new Set<string>());

  // The request ends after other changes to the attendees. It must add
  // the members to the list of that time, not to an old one.
  const latest = useRef({ attendees, setAttendees, organizerEmail });
  useEffect(() => {
    latest.current = { attendees, setAttendees, organizerEmail };
  });

  const remove = useCallback((groupId: string) => {
    if (!pendingIds.current.delete(groupId)) return false;
    setPending((groups) => groups.filter((g) => g.id !== groupId));
    return true;
  }, []);

  const add = useCallback(
    async (group: GroupSuggestion) => {
      if (pendingIds.current.has(group.id)) return;
      pendingIds.current.add(group.id);
      setPending((groups) => [...groups, group]);
      setError(null);

      let members;
      try {
        members = await fetchGroupMembers(group.id);
      } catch {
        if (remove(group.id)) setError("calendar.attendees.groupUnavailable");
        return;
      }
      // The user canceled the group.
      if (!remove(group.id)) return;
      if (members.length === 0) {
        setError("calendar.attendees.groupEmpty");
        return;
      }

      const current = latest.current;
      const next = addPeople(
        current.attendees,
        members.map(({ email, full_name }) => ({ email: email.toLowerCase(), name: full_name })),
        current.organizerEmail,
      );
      if (next === current.attendees) return;
      // Two groups can answer before the next render.
      current.attendees = next;
      current.setAttendees(next);
    },
    [remove],
  );

  const cancelAll = useCallback(() => {
    pendingIds.current.clear();
    setPending([]);
    setError(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return {
    pending,
    error,
    add: (group) => void add(group),
    cancel: remove,
    cancelAll,
    clearError,
  };
}
