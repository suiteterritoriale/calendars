import {
  useState,
  useCallback,
  useRef,
  useImperativeHandle,
  type Ref,
  useEffect,
  useMemo,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { Input, Badge, Spinner } from "@gouvfr-lasuite/ui-components";
import { useTranslation } from "react-i18next";
import { useContactSearch } from "@/features/contacts/hooks/useContactSearch";
import { suggestionKey } from "@/features/contacts/suggestionKey";
import type { ContactSuggestion } from "@/features/contacts/types";
import { AttendeeSuggestions } from "./AttendeeSuggestions";
import {
  addInvitees,
  countPendingAttendees,
  filterSuggestions,
  parseAttendeeList,
} from "./attendees-utils";
import type { GroupAttendees } from "./hooks/useGroupAttendees";
import { getBadgeType, getPartstatIcon } from "./partstatBadge";
import { CircleCheck, Enter, Retry, Warning, XMark } from "@gouvfr-lasuite/ui-components/icons";

import type { IcsAttendee, IcsOrganizer } from "ts-ics";

export interface AttendeesInputHandle {
  reportValidity(): boolean;
}

interface AttendeesInputProps {
  ref?: Ref<AttendeesInputHandle>;
  attendees: IcsAttendee[];
  onChange: (attendees: IcsAttendee[]) => void;
  organizerEmail?: string;
  organizer?: IcsOrganizer;
  /** Address of an attendee that the user cannot remove. */
  lockedEmail?: string;
  /**
   * The text of the input. The form keeps it, so that it stays when the
   * section folds. Without it, the input keeps its own text.
   */
  draft?: string;
  onDraftChange?: (draft: string) => void;
  /** The groups that the user picks, with their pending requests. */
  groups: GroupAttendees;
  /** Show the attendees only: no invite field and no remove button. */
  readOnly?: boolean;
}

// A shorter query that finds nothing does not show the "no results" row.
const MIN_NO_RESULTS_LENGTH = 3;

export function AttendeesInput({
  ref,
  attendees,
  onChange,
  organizerEmail,
  organizer,
  lockedEmail,
  draft,
  onDraftChange,
  groups,
  readOnly = false,
}: AttendeesInputProps) {
  const { t } = useTranslation();
  const [ownDraft, setOwnDraft] = useState("");
  const inputValue = draft ?? ownDraft;
  const setInputValue = onDraftChange ?? setOwnDraft;
  const [error, setError] = useState<string | null>(null);
  // The suggestions change while a group is added: the highlight follows a
  // suggestion, not a position, or Enter could pick another one.
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // A list of addresses is not a search query.
  const isList =
    /[,;<>]/.test(inputValue) || (inputValue.includes("@") && /\s/.test(inputValue.trim()));
  const {
    data: searchResults,
    isLoading: isSearching,
    isStale,
  } = useContactSearch(isList ? "" : inputValue);

  // Filter out already-added attendees and the organizer
  const suggestions = filterSuggestions(searchResults ?? [], attendees, organizerEmail);

  // -1 when the highlighted suggestion is gone.
  const highlightedIndex = suggestions.findIndex((s) => suggestionKey(s) === highlightedKey);

  const trimmedInput = inputValue.trim();
  // The results of an older query must not show, or Enter picks one of them.
  const shouldShowDropdown =
    showSuggestions && !isList && trimmedInput !== "" && !isSearching && !isStale;
  const hasNoResults =
    shouldShowDropdown &&
    trimmedInput.length >= MIN_NO_RESULTS_LENGTH &&
    suggestions.length === 0 &&
    searchResults !== undefined;
  const isDropdownOpen = (shouldShowDropdown && suggestions.length > 0) || hasNoResults;

  const pendingCount = useMemo(
    () => countPendingAttendees(trimmedInput, attendees, organizerEmail),
    [trimmedInput, attendees, organizerEmail],
  );

  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({
    reportValidity() {
      if (!trimmedInput) return true;
      const parsed = parseAttendeeList(trimmedInput);
      const invalid = parsed.invalid.length > 0 || parsed.attendees.length === 0;
      if (!invalid && pendingCount === 0) return true;

      setError(
        invalid
          ? t("calendar.attendees.invalidEmail")
          : t("calendar.attendees.pendingAddress", { count: pendingCount }),
      );
      // Focusing the field opens suggestions. Close them so Enter adds the draft.
      inputRef.current?.focus();
      setShowSuggestions(false);
      setHighlightedKey(null);
      return false;
    },
  }));

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const addAttendees = useCallback(
    (text: string, fullName?: string) => {
      const parsed = parseAttendeeList(text);

      if (parsed.attendees.length === 0) {
        if (parsed.invalid.length > 0) setError(t("calendar.attendees.invalidEmail"));
        return;
      }

      const invitees = parsed.attendees.map(({ email, name = fullName }) => ({ email, name }));
      const next = addInvitees(attendees, invitees, organizerEmail);
      if (next !== attendees) onChange(next);

      const hasInvalid = parsed.invalid.length > 0;
      const onlyOrganizer =
        parsed.attendees.length === 1 &&
        parsed.attendees[0].email === organizerEmail?.toLowerCase();
      if (!hasInvalid && onlyOrganizer) {
        setError(t("calendar.attendees.cannotAddOrganizer"));
        return;
      }

      setInputValue(parsed.invalid.join(", "));
      setError(hasInvalid ? t("calendar.attendees.invalidEmail") : null);
      setShowSuggestions(false);
      setHighlightedKey(null);
    },
    [attendees, onChange, organizerEmail, t],
  );

  // A single-line input drops line breaks, which joins the addresses of a pasted list.
  const handlePaste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (!/[\r\n]/.test(pasted)) return;

    e.preventDefault();
    const { value, selectionStart, selectionEnd } = e.currentTarget;
    const before = value.slice(0, selectionStart ?? value.length);
    const after = value.slice(selectionEnd ?? value.length);
    const text = before + pasted.replace(/[\r\n]+/g, ", ") + after;
    setInputValue(text.replace(/^[,\s]+|[,\s]+$/g, ""));
    setHighlightedKey(null);
    setError(null);
  }, []);

  const selectSuggestion = useCallback(
    (contact: ContactSuggestion) => {
      if (contact.kind === "group") {
        // A group is not an attendee. Its members with an address are.
        groups.add(contact);
        setError(null);
        setInputValue("");
        setShowSuggestions(false);
        setHighlightedKey(null);
        return;
      }
      addAttendees(contact.email, contact.invitation_name);
    },
    [addAttendees, groups],
  );

  const removeAttendee = useCallback(
    (emailToRemove: string) => {
      onChange(attendees.filter((a) => a.email !== emailToRemove));
    },
    [attendees, onChange],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      // Enter confirms an IME composition, it does not submit the field.
      if (e.nativeEvent.isComposing) return;

      if (e.key === "Escape") {
        // Escape closes the open suggestions, not the modal around the field.
        if (isDropdownOpen) e.stopPropagation();
        setShowSuggestions(false);
        setHighlightedKey(null);
        return;
      }

      if (
        shouldShowDropdown &&
        suggestions.length > 0 &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        e.preventDefault();
        const last = suggestions.length - 1;
        let next;
        if (e.key === "ArrowDown") {
          next = highlightedIndex < last ? highlightedIndex + 1 : 0;
        } else {
          next = highlightedIndex > 0 ? highlightedIndex - 1 : last;
        }
        setHighlightedKey(suggestionKey(suggestions[next]));
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        if (shouldShowDropdown && highlightedIndex >= 0) {
          selectSuggestion(suggestions[highlightedIndex]);
        } else {
          addAttendees(inputValue);
        }
      }
    },
    [
      isDropdownOpen,
      shouldShowDropdown,
      suggestions,
      highlightedIndex,
      selectSuggestion,
      addAttendees,
      inputValue,
    ],
  );

  const shownError =
    error ??
    (groups.failed.map(({ group, error: key }) => t(key, { name: group.name })).join(" ") || null);

  return (
    <div className="attendees-input" ref={containerRef}>
      {!readOnly && (
        <div className="attendees-input__field">
          <Input
            ref={inputRef}
            aria-invalid={!!shownError}
            aria-description={shownError || undefined}
            label={t("calendar.attendees.label")}
            hideLabel
            placeholder={t("calendar.attendees.placeholder")}
            variant="classic"
            fullWidth
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              setShowSuggestions(true);
              setHighlightedKey(null);
              if (error) setError(null);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onFocus={() => setShowSuggestions(!error)}
            state={shownError ? "error" : "default"}
            text={shownError || undefined}
            rightIcon={
              pendingCount > 0 ? (
                <button
                  type="button"
                  className="attendees-input__enter"
                  onClick={() => addAttendees(inputValue)}
                  aria-label={t("calendar.attendees.pressEnter", { count: pendingCount })}
                  title={t("calendar.attendees.pressEnter", { count: pendingCount })}
                >
                  <Enter />
                </button>
              ) : undefined
            }
          />

          {isDropdownOpen ? (
            <AttendeeSuggestions
              suggestions={suggestions}
              highlightedIndex={highlightedIndex}
              showEmpty={hasNoResults}
              onSelect={selectSuggestion}
              onHighlight={(index) => setHighlightedKey(suggestionKey(suggestions[index]))}
            />
          ) : null}
        </div>
      )}

      <div className="attendees-input__pills">
        {organizer && attendees.length > 0 && (
          <Badge type={"success"} className="attendees-input__pill">
            <CircleCheck />
            {organizer.email}
            <span className="attendees-input__organizer-label">
              ({t("calendar.attendees.organizer")})
            </span>
          </Badge>
        )}
        {groups.pending.map((group) => (
          <Badge key={group.id} type="neutral" className="attendees-input__pill">
            <Spinner size="sm" />
            {group.name}
            {!readOnly && (
              <button
                type="button"
                className="attendees-input__pill-remove"
                onClick={() => groups.cancel(group.id)}
                aria-label={t("calendar.attendees.cancelGroup", { name: group.name })}
              >
                <XMark />
              </button>
            )}
          </Badge>
        ))}
        {groups.failed.map(({ group, error: key }) => (
          <Badge
            key={group.id}
            type="danger"
            className="attendees-input__pill"
            title={t(key, { name: group.name })}
          >
            <Warning />
            {group.name}
            {!readOnly && key === "calendar.attendees.groupUnavailable" && (
              <button
                type="button"
                className="attendees-input__pill-remove"
                onClick={() => groups.add(group)}
                aria-label={t("calendar.attendees.retryGroup", { name: group.name })}
                title={t("calendar.attendees.retryGroup", { name: group.name })}
              >
                <Retry />
              </button>
            )}
            {!readOnly && (
              <button
                type="button"
                className="attendees-input__pill-remove"
                onClick={() => groups.dismiss(group.id)}
                aria-label={t("calendar.attendees.dismissGroup", { name: group.name })}
                title={t("calendar.attendees.dismissGroup", { name: group.name })}
              >
                <XMark />
              </button>
            )}
          </Badge>
        ))}
        {attendees.map((attendee) => (
          <Badge
            key={attendee.email}
            type={getBadgeType(attendee.partstat)}
            className="attendees-input__pill"
          >
            {getPartstatIcon(attendee.partstat)}
            {attendee.email}
            {!readOnly && attendee.email.toLowerCase() !== lockedEmail?.toLowerCase() && (
              <button
                type="button"
                className="attendees-input__pill-remove"
                onClick={() => removeAttendee(attendee.email)}
                aria-label={t("calendar.attendees.remove")}
              >
                <XMark />
              </button>
            )}
          </Badge>
        ))}
      </div>
    </div>
  );
}
