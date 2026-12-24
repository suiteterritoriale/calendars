import { useTranslation } from "react-i18next";
import { Button, Input, Switch } from "@gouvfr-lasuite/ui-components";
import { ScopeEditor } from "./ScopeEditor";
import { Retry } from "@gouvfr-lasuite/ui-components/icons";

import type { ChannelScopeValue } from "../types";

// Same limit as the `name` field of the channel API.
const NAME_MAX_LENGTH = 255;

type ChannelFormProps = {
  name: string;
  onNameChange: (name: string) => void;
  scopes: ChannelScopeValue[];
  offeredScopes: readonly ChannelScopeValue[];
  onScopesChange: (scopes: ChannelScopeValue[]) => void;
  /** Show the active toggle. Omit on create. */
  isActive?: boolean;
  onIsActiveChange?: (value: boolean) => void;
  /** Show the regenerate-token row. Omit on create. */
  onRegenerate?: () => void;
  /** Show the scope editor. Default true. Hidden for channel types
   *  whose scopes are not user-configurable (e.g. ical-feed). */
  showScopes?: boolean;
  disabled?: boolean;
};

export const ChannelForm = ({
  name,
  onNameChange,
  scopes,
  offeredScopes,
  onScopesChange,
  isActive,
  onIsActiveChange,
  onRegenerate,
  showScopes = true,
  disabled = false,
}: ChannelFormProps) => {
  const { t } = useTranslation();
  const showActive = isActive !== undefined && onIsActiveChange !== undefined;

  return (
    <div className="channel-edit-modal">
      <Input
        label={t("integrations.create.nameLabel")}
        value={name}
        onChange={(e) => onNameChange((e.target as HTMLInputElement).value)}
        maxLength={NAME_MAX_LENGTH}
        fullWidth
        disabled={disabled}
      />
      {showActive && (
        <Switch
          label={t("integrations.edit.activeLabel")}
          checked={isActive}
          onChange={(e) => onIsActiveChange((e.target as HTMLInputElement).checked)}
          disabled={disabled}
        />
      )}
      {showScopes && (
        <ScopeEditor
          scopes={scopes}
          offeredScopes={offeredScopes}
          onChange={onScopesChange}
          disabled={disabled}
        />
      )}
      {onRegenerate && (
        <div className="channel-edit-modal__regenerate">
          <div>
            <div className="channel-edit-modal__regenerate-title">
              {t("integrations.regenerate.title")}
            </div>
            <p className="channel-edit-modal__regenerate-description">
              {t("integrations.regenerate.description")}
            </p>
          </div>
          <Button
            color="neutral"
            size="small"
            onClick={onRegenerate}
            disabled={disabled}
            icon={<Retry />}
          >
            {t("integrations.regenerate.button")}
          </Button>
        </div>
      )}
    </div>
  );
};
