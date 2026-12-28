import { extractUrl } from "./eventDisplayRules";

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const TRAILING_PUNCTUATION_RE = /[.,;:!?)\]>"']+$/;

/**
 * Turn what the user typed or pasted into a video conference link.
 *
 * A single token without a scheme gets "https://". A pasted text with
 * spaces (a whole invitation) gives its first http(s) link. Returns null
 * unless the result is an http(s) link with a dotted host and no
 * credentials.
 */
export const normalizeVisioUrl = (raw: string): string | null => {
  const text = raw.trim();
  if (!text) return null;

  let candidate: string;
  if (/\s/.test(text)) {
    const found = extractUrl(text);
    if (!found) return null;
    candidate = found.replace(TRAILING_PUNCTUATION_RE, "");
  } else {
    candidate = SCHEME_RE.test(text) ? text : `https://${text}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!parsed.hostname.includes(".")) return null;
  if (parsed.username || parsed.password) return null;
  return candidate;
};

const randomLetters = (n: number): string =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    "",
  );

export const generateVisioRoomId = (): string =>
  `${randomLetters(3)}-${randomLetters(4)}-${randomLetters(3)}`;
