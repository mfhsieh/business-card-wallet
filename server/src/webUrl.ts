// Shared website/email safety rules for client links, vCard
// export and server-side derivation. Card fields are external
// data (OCR/import), so dangerous schemes and credential-bearing
// URLs never become links or exported URL values. The original
// text can remain on the card for the user to correct; only the
// actionable/exported form is withheld.

const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HOST_PORT = /^[^/:?#]+:\d+(?:[/?#]|$)/;

/** Normalize a website value to an http/https URL, or "" when it
 * is not safe/actionable. Bare hosts and host:port values get
 * https://; protocol-relative values get https:. */
export function normalizeWebUrl(value: string): string {
  const raw = value.trim();
  if (!raw || CONTROL_OR_SPACE.test(raw)) return "";
  let candidate: string;
  if (/^https?:\/\//i.test(raw)) {
    candidate = raw;
  } else if (raw.startsWith("//")) {
    candidate = `https:${raw}`;
  } else if (SCHEME.test(raw) && !HOST_PORT.test(raw)) {
    return "";
  } else {
    candidate = `https://${raw}`;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (!url.hostname || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

export function isSafeWebUrl(value: string): boolean {
  return normalizeWebUrl(value) !== "";
}

/** A single plausible mailbox address for mailto/vCard use.
 * This intentionally rejects display-name forms, lists and
 * header/query injection characters. */
export function normalizeEmailAddress(value: string): string {
  const address = value.trim();
  if (
    !address ||
    address.length > 500 ||
    CONTROL_OR_SPACE.test(address) ||
    /[?#&;,<>"'()[\]\\]/.test(address)
  ) {
    return "";
  }
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1) return "";
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..") ||
    !/^[A-Za-z0-9.-]+$/.test(domain)
  ) {
    return "";
  }
  return address;
}
