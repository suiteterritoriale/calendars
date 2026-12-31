import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@gouvfr-lasuite/ui-components";
import { SectionRow } from "./SectionRow";
import { generateVisioRoomId } from "../utils/visio";
import { CustomVisioLinkInput } from "./CustomVisioLinkInput";
import { VisioLinkDisplay } from "./VisioLinkDisplay";
import { sanitizeIcsUrl } from "../../../services/event-calendar/EventCalendarAdapter";
import { Meet } from "@gouvfr-lasuite/ui-components/icons";

interface VideoConferenceSectionProps {
  url: string;
  onChange: (url: string) => void;
  /** Empty when the instance has no visio service: only custom links. */
  baseUrl: string;
  alwaysOpen?: boolean;
  isExpanded?: boolean;
  onToggle?: () => void;
  /** Show the link only, without the actions to change it. */
  readOnly?: boolean;
}

export const VideoConferenceSection = ({
  url,
  onChange,
  baseUrl,
  alwaysOpen,
  isExpanded,
  onToggle,
  readOnly = false,
}: VideoConferenceSectionProps) => {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);

  // SECURITY: even though EventCalendarAdapter sanitizes the ICS URL
  // property at the data boundary, also sanitize here at the sink so
  // any future code path that constructs ``url`` from a different
  // source still gets filtered before it lands in <a href={url}>.
  // The cost is one extra parse on render; the benefit is a hard
  // guarantee that this <a> can never carry javascript:/data:/file:.
  const safeUrl = sanitizeIcsUrl(url);

  const handleCreateVisio = () => {
    if (!baseUrl) return;
    const roomId = generateVisioRoomId();
    onChange(`${baseUrl.replace(/\/$/, "")}/${roomId}`);
  };

  const handleSubmitCustom = (customUrl: string) => {
    onChange(customUrl);
    setIsEditing(false);
  };

  if (readOnly && !safeUrl) return null;

  const renderContent = () => {
    // First, so that a link in edition shows again if the calendar becomes
    // read-only.
    if (readOnly && safeUrl) return <VisioLinkDisplay url={safeUrl} />;

    if (isEditing || (!safeUrl && !baseUrl)) {
      // Without a link or a visio service, there is nothing to go back to.
      const canCancel = !!safeUrl || !!baseUrl;
      return (
        <CustomVisioLinkInput
          initialValue={safeUrl ?? ""}
          onSubmit={handleSubmitCustom}
          onCancel={canCancel ? () => setIsEditing(false) : undefined}
          autoFocus
        />
      );
    }

    if (safeUrl) {
      return (
        <VisioLinkDisplay
          url={safeUrl}
          onEdit={() => setIsEditing(true)}
          onRemove={() => onChange("")}
        />
      );
    }

    return (
      <div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
        <Button size="small" color="brand" variant="secondary" onClick={handleCreateVisio}>
          {t("calendar.event.sections.createVisio")}
        </Button>
        <Button size="small" color="neutral" variant="tertiary" onClick={() => setIsEditing(true)}>
          {t("calendar.event.sections.useCustomVisio")}
        </Button>
      </div>
    );
  };

  return (
    <SectionRow
      icon={<Meet />}
      label={t("calendar.event.sections.addVideoConference")}
      isEmpty={!url}
      alwaysOpen={alwaysOpen}
      isExpanded={isExpanded}
      onToggle={onToggle}
    >
      {renderContent()}
    </SectionRow>
  );
};
