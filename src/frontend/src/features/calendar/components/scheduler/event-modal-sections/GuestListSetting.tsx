import { useTranslation } from "react-i18next";
import { Checkbox } from "@gouvfr-lasuite/ui-components";

import type { IcsAttendee } from "ts-ics";

interface GuestListSettingProps {
  hidden: boolean;
  onChange: (hidden: boolean) => void;
  /** The guests already got invitations that show the guest list. */
  wasSent: boolean;
  /** Guests who can view the calendar, and thus the guest list there. */
  viewers: IcsAttendee[];
}

export const GuestListSetting = ({ hidden, onChange, wasSent, viewers }: GuestListSettingProps) => {
  const { t, i18n } = useTranslation();
  const names = new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(
    viewers.map((v) => v.name || v.email),
  );

  return (
    <div className="guest-list-setting">
      <Checkbox
        label={t("calendar.attendees.guestsSeeList")}
        checked={!hidden}
        onChange={(e) => onChange(!e.target.checked)}
      />
      {hidden && (
        <p className="guest-list-setting__help">{t("calendar.attendees.guestListHiddenHelp")}</p>
      )}
      {hidden && wasSent && (
        <p className="guest-list-setting__warning" role="status">
          {t("calendar.attendees.guestListAlreadySent")}
        </p>
      )}
      {hidden && viewers.length > 0 && (
        <p className="guest-list-setting__help">
          {t("calendar.attendees.guestListViewers", { names, count: viewers.length })}
        </p>
      )}
    </div>
  );
};
