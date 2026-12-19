import { useTranslation } from "react-i18next";
import { Button, IconSize } from "@gouvfr-lasuite/ui-components";
import { Edit, XMark } from "@gouvfr-lasuite/ui-components/icons";

interface VisioLinkDisplayProps {
  url: string;
  /** Without it, the link has no edit button. */
  onEdit?: () => void;
  /** Without it, the link has no remove button. */
  onRemove?: () => void;
}

export const VisioLinkDisplay = ({ url, onEdit, onRemove }: VisioLinkDisplayProps) => {
  const { t } = useTranslation();

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
      <a href={url} target="_blank" rel="noopener noreferrer" style={{ wordBreak: "break-all" }}>
        {url}
      </a>
      {onEdit && (
        <Button
          size="small"
          color="neutral"
          variant="tertiary"
          // The pencil glyph fills its whole box: at the small size it
          // matches the cross next to it.
          icon={<Edit size={IconSize.SMALL} />}
          onClick={onEdit}
          aria-label={t("calendar.event.sections.editVisio")}
        />
      )}
      {onRemove && (
        <Button
          size="small"
          color="neutral"
          variant="tertiary"
          icon={<XMark />}
          onClick={onRemove}
          aria-label={t("calendar.event.sections.removeVisio")}
        />
      )}
    </div>
  );
};
