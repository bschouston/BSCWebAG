import { randomBytes } from "crypto";
import { publicSiteUrl } from "@/lib/site-url";

export function newRegistrationInviteToken(): string {
  return randomBytes(32).toString("hex");
}

export function registrationInviteIsValid(
  event: {
    registrationInviteEnabled?: unknown;
    registrationInviteToken?: unknown;
  } | null | undefined,
  invite: unknown
): boolean {
  if (typeof invite !== "string" || !invite.trim()) return false;
  if (event?.registrationInviteEnabled !== true) return false;
  const token = event?.registrationInviteToken;
  return typeof token === "string" && token.length > 0 && token === invite.trim();
}

export function buildRegistrationInviteUrl(opts: {
  formId: string;
  eventId: string;
  token: string;
  origin?: string | null;
}): string {
  const base = (opts.origin || publicSiteUrl()).replace(/\/$/, "");
  const formId = encodeURIComponent(opts.formId);
  const eventId = encodeURIComponent(opts.eventId);
  const invite = encodeURIComponent(opts.token);
  return `${base}/register/f/${formId}?eventId=${eventId}&invite=${invite}`;
}
