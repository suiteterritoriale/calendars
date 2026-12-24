import { useTranslation } from "react-i18next";
import { TextArea, Icon, IconType } from "@gouvfr-lasuite/ui-components";
import { SectionRow } from "./SectionRow";

interface DescriptionSectionProps {
  description: string;
  onChange: (value: string) => void;
  alwaysOpen?: boolean;
  isExpanded?: boolean;
  onToggle?: () => void;
  /** Shows the text without letting the user change it. */
  readOnly?: boolean;
}

export const DescriptionSection = ({
  description,
  onChange,
  alwaysOpen,
  isExpanded,
  onToggle,
  readOnly = false,
}: DescriptionSectionProps) => {
  const { t } = useTranslation();

  return (
    <SectionRow
      icon={<Icon name="notes" type={IconType.OUTLINED} aria-hidden />}
      label={t("calendar.event.sections.addDescription")}
      isEmpty={!description}
      alwaysOpen={alwaysOpen}
      isExpanded={isExpanded}
      onToggle={onToggle}
      iconAlign="flex-start"
    >
      <TextArea
        label={t("calendar.event.description")}
        placeholder={t("calendar.event.descriptionPlaceholder")}
        value={description}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        rows={5}
        fullWidth
        variant="classic"
        hideLabel
      />
    </SectionRow>
  );
};
