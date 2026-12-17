import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@gouvfr-lasuite/ui-components";
import { XMark } from "@gouvfr-lasuite/ui-components/icons";
import { normalizeVisioUrl } from "./normalizeVisioUrl";

interface CustomVisioLinkInputProps {
  initialValue?: string;
  onSubmit: (url: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}

export const CustomVisioLinkInput = ({
  initialValue = "",
  onSubmit,
  onCancel,
  autoFocus,
}: CustomVisioLinkInputProps) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initialValue);
  const [hasError, setHasError] = useState(false);
  // Set once the input submits or cancels, so that the blur of the
  // unmounting input does not submit again.
  const doneRef = useRef(false);

  const cancel = () => {
    if (doneRef.current || !onCancel) return;
    doneRef.current = true;
    onCancel();
  };

  const commit = () => {
    if (doneRef.current) return;
    if (!draft.trim()) {
      cancel();
      return;
    }
    const url = normalizeVisioUrl(draft);
    if (!url) {
      setHasError(true);
      return;
    }
    doneRef.current = true;
    onSubmit(url);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape" && onCancel) {
      // Keep the modal open: it closes on Escape.
      e.stopPropagation();
      cancel();
    }
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "4px", width: "100%" }}>
      <Input
        label={t("calendar.event.sections.videoLink")}
        hideLabel
        value={draft}
        placeholder={t("calendar.event.sections.customVisioPlaceholder")}
        onChange={(e) => {
          setDraft(e.target.value);
          setHasError(false);
        }}
        onKeyDown={handleKeyDown}
        onBlur={commit}
        autoFocus={autoFocus}
        state={hasError ? "error" : "default"}
        text={hasError ? t("calendar.event.sections.invalidVisioLink") : undefined}
        variant="classic"
        fullWidth
      />
      {onCancel && (
        <Button
          size="small"
          color="neutral"
          variant="tertiary"
          icon={<XMark />}
          // Keep the focus in the input: a blur would save the draft first.
          onMouseDown={(e) => e.preventDefault()}
          onClick={cancel}
          aria-label={t("calendar.event.sections.cancelCustomVisio")}
        />
      )}
    </div>
  );
};
