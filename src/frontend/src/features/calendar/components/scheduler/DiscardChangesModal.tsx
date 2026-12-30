/**
 * DiscardChangesModal component.
 * Asks before the event form closes and loses the changes of the user.
 */

import { useTranslation } from "react-i18next";
import { Button, Modal, ModalSize } from "@gouvfr-lasuite/ui-components";

import type { DiscardChangesModalProps } from "./types";

export const DiscardChangesModal = ({ isOpen, onConfirm, onCancel }: DiscardChangesModalProps) => {
  const { t } = useTranslation();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title={t("calendar.event.discardTitle")}
      size={ModalSize.SMALL}
      rightActions={
        <>
          <Button color="neutral" onClick={onCancel}>
            {t("calendar.event.keepEditing")}
          </Button>
          <Button color="error" onClick={onConfirm}>
            {t("calendar.event.discard")}
          </Button>
        </>
      }
    >
      <p>{t("calendar.event.discardMessage")}</p>
    </Modal>
  );
};
