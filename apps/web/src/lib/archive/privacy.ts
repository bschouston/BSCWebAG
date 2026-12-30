/** Filters that keep contact details, birth dates, and images out of archives. */

const EMAIL = /[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}/i;
const LINK = /(https?:|data:|gs:|blob:|firebasestorage|storage\.googleapis|www\.|\.(png|jpe?g|gif|webp|heic|svg)\b)/i;
const PHONE = /(?:\+?\d[\s().-]*){10,}/;
const FULL_DATE = /\b(\d{1,2}[/.-]\d{1,2}[/.-](19|20)\d{2}|(19|20)\d{2}-\d{1,2}-\d{1,2})\b/;

const BLOCKED_FIELD =
  /(e-?mail|phone|mobile|\bcell\b|\btel\b|whats ?app|contact|birth|\bdob\b|d\.o\.b|photo|portrait|picture|\bpic\b|image|avatar|selfie|headshot|signature|waiver|agreement|url|link|address|\bits\b|its ?number|emergency|\bice\b|passport|ssn|password|medical|injur|allerg)/i;

const BLOCKED_TYPES = new Set(["email", "tel", "date", "photo", "signature", "file", "image"]);

const words = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");

export function isBlockedProfileField(id: string, label: string, type?: string): boolean {
  if (type && BLOCKED_TYPES.has(type)) return true;
  return BLOCKED_FIELD.test(words(id)) || BLOCKED_FIELD.test(words(label));
}

export function hasPrivateContent(value: string): boolean {
  return EMAIL.test(value) || LINK.test(value) || PHONE.test(value) || FULL_DATE.test(value);
}

/** A display name, or the fallback when the stored name is really contact data. */
export function safeName(value: unknown, fallback: string): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s || EMAIL.test(s) || LINK.test(s) || PHONE.test(s)) return fallback;
  return s;
}

export function safeText(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  return s && !hasPrivateContent(s) && s !== "Saved" ? s : null;
}

export function safeColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value.trim()) ? value.trim() : null;
}

type Ymd = { y: number; m: number; d: number };

export function parseBirthDate(raw: unknown): Ymd | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  let y: number, m: number, d: number;
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
  if (us) [m, d, y] = [Number(us[1]), Number(us[2]), Number(us[3])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d };
}

export function ageOn(dob: unknown, onIso: string | null, timeZone: string): number | null {
  const birth = parseBirthDate(dob);
  if (!birth || !onIso) return null;
  const on = new Date(onIso);
  if (Number.isNaN(on.getTime())) return null;
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(on)
    .split("-")
    .map(Number);
  let age = y - birth.y;
  if (m < birth.m || (m === birth.m && d < birth.d)) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}
