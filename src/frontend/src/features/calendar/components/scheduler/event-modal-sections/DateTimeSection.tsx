import { useTranslation } from "react-i18next";
import { Input } from "@gouvfr-lasuite/ui-components";
import { SectionRow } from "./SectionRow";
import { Clock, ArrowRight } from "@gouvfr-lasuite/ui-components/icons";

interface DateTimeSectionProps {
  startDateTime: string;
  endDateTime: string;
  isAllDay: boolean;
  onStartChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onEndChange: (value: string) => void;
  onAllDayChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** Shows the dates without letting the user change them. */
  readOnly?: boolean;
}

export const DateTimeSection = ({
  startDateTime,
  endDateTime,
  isAllDay,
  onStartChange,
  onEndChange,
  onAllDayChange,
  readOnly = false,
}: DateTimeSectionProps) => {
  const { t } = useTranslation();

  return (
    <div>
      <SectionRow
        icon={<Clock />}
        label={t("calendar.event.sections.addDateTime")}
        isEmpty={!startDateTime || !endDateTime}
        alwaysOpen={true}
        iconAlign="flex-start"
      >
        <div className="datetime-section">
          <div className="datetime-section__inputs">
            <Input
              type={isAllDay ? "date" : "datetime-local"}
              label={t("calendar.event.start")}
              value={startDateTime}
              readOnly={readOnly}
              onChange={onStartChange}
              fullWidth
              hideLabel
              variant="classic"
            />
            <ArrowRight className="datetime-section__arrow" aria-hidden="true" />
            <Input
              type={isAllDay ? "date" : "datetime-local"}
              label={t("calendar.event.end")}
              value={endDateTime}
              readOnly={readOnly}
              onChange={(e) => onEndChange(e.target.value)}
              fullWidth
              hideLabel
              variant="classic"
            />
          </div>
          <label className="datetime-section__allday">
            <input
              type="checkbox"
              checked={isAllDay}
              onChange={onAllDayChange}
              disabled={readOnly}
            />
            <span>{t("calendar.event.allDay")}</span>
          </label>
        </div>
      </SectionRow>
    </div>
  );
};
