export const CHANNEL_SCOPES = [
  "calendars:read",
  "calendars:write",
  "events:read",
  "events:write",
] as const;

export type ChannelScopeValue = (typeof CHANNEL_SCOPES)[number];

// Backend-enforced enum values. Keep these in sync with:
// - src/backend/core/api/serializers.py (ChannelCreateSerializer.type choices)
// - src/backend/core/enums.py (ChannelScopeLevel)
export const CHANNEL_TYPES = ["caldav", "ical-feed"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CHANNEL_SCOPE_LEVELS = ["global", "user", "calendar"] as const;
export type ChannelScopeLevel = (typeof CHANNEL_SCOPE_LEVELS)[number];

export type Channel = {
  id: string;
  name: string;
  type: ChannelType;
  scopes: ChannelScopeValue[];
  scope_level: ChannelScopeLevel;
  caldav_path: string;
  url: string | null;
  user: string;
  organization: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  settings: Record<string, unknown>;
};

export type ChannelWithToken = Channel & {
  token: string;
  password: string;
};

/**
 * Give the scopes a user can pick for a channel, or for a new channel when
 * there is none. The backend allows calendars:write only on global channels,
 * which users cannot create. A channel that is global, or that already has
 * that scope from an older version, keeps the option so it can be removed.
 */
export const getOfferedScopes = (channel?: Channel): readonly ChannelScopeValue[] =>
  channel?.scope_level === "global" || channel?.scopes.includes("calendars:write")
    ? CHANNEL_SCOPES
    : CHANNEL_SCOPES.filter((scope) => scope !== "calendars:write");

export type ChannelCreateRequest = {
  name: string;
  type: ChannelType;
  scope_level: ChannelScopeLevel;
  scopes: ChannelScopeValue[];
  caldav_path?: string;
  calendar_name?: string;
};
