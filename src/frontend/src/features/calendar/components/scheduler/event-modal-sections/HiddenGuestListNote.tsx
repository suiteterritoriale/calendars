import { useTranslation } from "react-i18next";

/** Shown to a guest when the organizer hides the guest list. */
export const HiddenGuestListNote = () => {
  const { t } = useTranslation();
  return (
    <p className="guest-list-setting guest-list-setting__help">
      {t("calendar.attendees.guestListHiddenByOrganizer")}
    </p>
  );
};
