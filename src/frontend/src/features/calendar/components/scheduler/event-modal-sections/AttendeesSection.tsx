import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { AttendeesInput, type AttendeesInputHandle } from "../AttendeesInput";
import type { GroupAttendees } from "../hooks/useGroupAttendees";
import { SectionRow } from "./SectionRow";
import { Icon, IconType } from "@gouvfr-lasuite/ui-components";

import type { IcsAttendee, IcsOrganizer } from "ts-ics";

interface AttendeesSectionProps {
  ref?: Ref<AttendeesInputHandle>;
  attendees: IcsAttendee[];
  onChange: (attendees: IcsAttendee[]) => void;
  organizerEmail?: string;
  organizer?: IcsOrganizer;
  lockedEmail?: string;
  alwaysOpen?: boolean;
  isExpanded?: boolean;
  onToggle?: () => void;
  draft?: string;
  onDraftChange?: (draft: string) => void;
  groups: GroupAttendees;
  readOnly?: boolean;
}

export const AttendeesSection = ({
  ref,
  attendees,
  onChange,
  organizerEmail,
  organizer,
  lockedEmail,
  alwaysOpen,
  isExpanded,
  onToggle,
  draft,
  onDraftChange,
  groups,
  readOnly,
}: AttendeesSectionProps) => {
  const { t } = useTranslation();

  return (
    <SectionRow
      icon={<Icon name="group" type={IconType.OUTLINED} aria-hidden />}
      label={t("calendar.event.sections.addAttendees")}
      isEmpty={attendees.length === 0}
      alwaysOpen={alwaysOpen}
      isExpanded={isExpanded}
      onToggle={onToggle}
      iconAlign="flex-start"
    >
      <AttendeesInput
        ref={ref}
        attendees={attendees}
        onChange={onChange}
        organizerEmail={organizerEmail}
        organizer={organizer}
        lockedEmail={lockedEmail}
        draft={draft}
        onDraftChange={onDraftChange}
        groups={groups}
        readOnly={readOnly}
      />
    </SectionRow>
  );
};
