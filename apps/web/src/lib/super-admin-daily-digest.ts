import "server-only";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  addChicagoDateKeyDays,
  chicagoDateKey,
  chicagoWallToUtc,
  CLUB_TIMEZONE,
} from "@/lib/chicago-time";
import { chicagoDayBounds } from "@/lib/ymd-range";
import { memberFullName } from "@/lib/member-name";
import { adminAuditActionLabel } from "@/lib/admin-audit";
import { weeklyOccurrenceOverdue, weeklyEventTraceLabel } from "@/lib/weekly-rsvp";
import { formatOccurrenceUpdateDescription } from "@/lib/weekly-event-ledger";

export type DailyDigestNewMember = {
  name: string;
  email: string;
  itsNumber: string;
};

export type DailyDigestSummary = {
  dateKey: string;
  dateLabel: string;
  needsAttention: string[];
  newMembers: DailyDigestNewMember[];
  weekly: { items: string[] };
  featured: { items: string[] };
  tokens: { items: string[] };
  shop: { items: string[] };
  billing: { items: string[] };
  adminActivity: { items: string[] };
};

const LIST_CAP = 80;

function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (
    typeof value === "object" &&
    value !== null &&
    "toDate" in value &&
    typeof (value as { toDate: () => Date }).toDate === "function"
  ) {
    const d = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function inRange(d: Date | null, start: Date, end: Date): boolean {
  if (!d) return false;
  const t = d.getTime();
  return t >= start.getTime() && t <= end.getTime();
}

function dollarsFromCents(cents: unknown): number {
  const n = typeof cents === "number" ? cents : Number(cents);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function formatDateLabel(dateKey: string): string {
  const noon = chicagoWallToUtc(`${dateKey}T12:00:00`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CLUB_TIMEZONE,
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(noon);
}

function pushCapped(list: string[], line: string) {
  if (list.length < LIST_CAP) list.push(line);
}

function cappedNote(list: string[], total: number) {
  if (total > list.length) {
    list.push(`…and ${total - list.length} more`);
  }
}

function nameFromUserData(d: Record<string, unknown> | undefined, fallback = "Unknown member"): string {
  if (!d) return fallback;
  return (
    memberFullName({
      firstName: typeof d.firstName === "string" ? d.firstName : null,
      lastName: typeof d.lastName === "string" ? d.lastName : null,
      displayName: typeof d.displayName === "string" ? d.displayName : null,
    }) || fallback
  );
}

function registrationName(d: Record<string, unknown>): string {
  const first = typeof d.firstName === "string" ? d.firstName.trim() : "";
  const last = typeof d.lastName === "string" ? d.lastName.trim() : "";
  const joined = [first, last].filter(Boolean).join(" ");
  if (joined) return joined;
  if (typeof d.email === "string" && d.email.trim()) return d.email.trim();
  return "Unknown registrant";
}

function eventIdFromRegistrationPath(path: string): string | null {
  const parts = path.split("/");
  const i = parts.indexOf("events");
  if (i >= 0 && parts[i + 1]) return parts[i + 1];
  return null;
}

function shopLineSummary(d: Record<string, unknown>): string {
  const buyer =
    (typeof d.buyerName === "string" && d.buyerName.trim()) ||
    (typeof d.buyerEmail === "string" && d.buyerEmail.trim()) ||
    "Unknown buyer";
  const lines = Array.isArray(d.lines) ? d.lines : [];
  const names = lines
    .slice(0, 3)
    .map((raw) => {
      if (!raw || typeof raw !== "object") return null;
      const l = raw as { name?: unknown; qty?: unknown };
      const name = typeof l.name === "string" ? l.name.trim() : "";
      if (!name) return null;
      const qty = Number(l.qty) || 1;
      return qty > 1 ? `${name} ×${qty}` : name;
    })
    .filter(Boolean) as string[];
  const more = lines.length > 3 ? ` (+${lines.length - 3} more)` : "";
  const items = names.length ? names.join(", ") + more : "order";
  const total = typeof d.total === "number" ? d.total : Number(d.total) || 0;
  return `${buyer} — ${items} (${money(total)})`;
}

function isLikelyUserUid(id: string): boolean {
  if (!id) return false;
  if (id === "stripe_webhook") return false;
  if (id.includes(":")) return false;
  return id.length >= 10;
}

async function hydrateUsers(
  adminDb: Firestore,
  uids: string[]
): Promise<Map<string, { name: string; email: string }>> {
  const map = new Map<string, { name: string; email: string }>();
  const unique = [...new Set(uids.filter(isLikelyUserUid))];
  if (unique.length === 0) return map;
  const snaps = await adminDb.getAll(...unique.map((uid) => adminDb.collection("users").doc(uid)));
  for (const snap of snaps) {
    if (!snap.exists) {
      map.set(snap.id, { name: snap.id, email: "" });
      continue;
    }
    const d = snap.data() as Record<string, unknown>;
    map.set(snap.id, {
      name: nameFromUserData(d, snap.id),
      email: typeof d.email === "string" ? d.email : "",
    });
  }
  return map;
}

async function hydrateEvents(
  adminDb: Firestore,
  eventIds: string[]
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(eventIds.filter(Boolean))];
  if (unique.length === 0) return map;
  const snaps = await adminDb.getAll(...unique.map((id) => adminDb.collection("events").doc(id)));
  for (const snap of snaps) {
    if (!snap.exists) {
      map.set(snap.id, snap.id);
      continue;
    }
    const d = snap.data() as Record<string, unknown>;
    const featuredTitle = typeof d.title === "string" ? d.title.trim() : "";
    const label =
      d.category === "WEEKLY_SPORTS"
        ? weeklyEventTraceLabel(d)
        : featuredTitle || weeklyEventTraceLabel(d);
    map.set(snap.id, label || snap.id);
  }
  return map;
}

function resolvePartyName(
  id: string,
  users: Map<string, { name: string; email: string }>
): string {
  if (!id) return "—";
  if (isLikelyUserUid(id)) return users.get(id)?.name ?? id;
  if (id === "stripe_webhook") return "Stripe webhook";
  if (id.startsWith("event:")) return `Event ${id.slice(6)}`;
  if (id.startsWith("series:")) return `Series ${id.slice(7)}`;
  return id;
}

function auditDetailLine(opts: {
  action: string;
  adminName: string;
  targetName: string;
  targetUid: string;
  meta: Record<string, unknown>;
  eventLabels: Map<string, string>;
}): string {
  const label = adminAuditActionLabel(opts.action);
  const meta = opts.meta;
  const eventId = typeof meta.eventId === "string" ? meta.eventId : "";
  const eventLabel = eventId ? opts.eventLabels.get(eventId) || eventId : "";
  const parts: string[] = [label];

  if (eventLabel) parts.push(eventLabel);

  if (opts.action === "weekly.update_occurrence") {
    const changes = formatOccurrenceUpdateDescription(meta.changes);
    if (changes) parts.push(changes);
  } else if (opts.action === "weekly.rsvp_override" && meta.rsvpManualOverride != null) {
    parts.push(`override=${String(meta.rsvpManualOverride)}`);
  } else if (opts.action === "weekly.cancel_rsvp" || opts.action === "rsvp.status") {
    if (opts.targetName && opts.targetName !== "—") parts.push(opts.targetName);
  } else if (
    opts.action.startsWith("billing.") ||
    opts.action.startsWith("tokens.") ||
    opts.action.startsWith("account.") ||
    opts.action.startsWith("identity.") ||
    opts.action.startsWith("its.") ||
    opts.action === "profile.update"
  ) {
    if (opts.targetName && opts.targetName !== "—") parts.push(opts.targetName);
  } else if (opts.targetUid && !opts.targetUid.startsWith("event:") && !opts.targetUid.startsWith("series:")) {
    if (opts.targetName && opts.targetName !== "—") parts.push(opts.targetName);
  }

  if (opts.action === "weekly.finalize" && meta.tokensFinal != null) {
    parts.push(`tokensFinal=${String(meta.tokensFinal)}`);
  }
  if (opts.action === "tokens.adjust" && meta.amount != null) {
    parts.push(`${Number(meta.amount) >= 0 ? "+" : ""}${String(meta.amount)} tokens`);
  }

  parts.push(`by ${opts.adminName}`);
  return parts.join(" — ");
}

export function chicagoHour(date: Date): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: CLUB_TIMEZONE,
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(date).find((p) => p.type === "hour")?.value;
  return Number(hour ?? "0");
}

/** Prior Chicago calendar day relative to `now`. */
export function priorChicagoDateKey(now = new Date()): string {
  return addChicagoDateKeyDays(chicagoDateKey(now), -1);
}

export async function gatherSuperAdminDailyDigest(
  adminDb: Firestore,
  dateKey: string
): Promise<DailyDigestSummary> {
  const bounds = chicagoDayBounds(dateKey, dateKey);
  const start = bounds.start!;
  const end = bounds.end!;
  const startTs = Timestamp.fromDate(start);
  const endTs = Timestamp.fromDate(end);
  const dateLabel = formatDateLabel(dateKey);

  const summary: DailyDigestSummary = {
    dateKey,
    dateLabel,
    needsAttention: [],
    newMembers: [],
    weekly: { items: [] },
    featured: { items: [] },
    tokens: { items: [] },
    shop: { items: [] },
    billing: { items: [] },
    adminActivity: { items: [] },
  };

  // ── New members ──────────────────────────────────────────────────────────
  try {
    const usersSnap = await adminDb
      .collection("users")
      .where("createdAt", ">=", startTs)
      .where("createdAt", "<=", endTs)
      .orderBy("createdAt", "asc")
      .get();
    for (const doc of usersSnap.docs) {
      const d = doc.data();
      const name = nameFromUserData(d as Record<string, unknown>);
      const email = typeof d.email === "string" ? d.email : "";
      const its =
        typeof d.itsNumber === "string" && d.itsNumber.trim()
          ? d.itsNumber.trim()
          : "(none)";
      summary.newMembers.push({ name, email, itsNumber: its });
    }
  } catch (e) {
    console.error("daily digest new members", e);
  }

  // ── Weekly RSVPs (created + cancelled) ───────────────────────────────────
  const weeklyEventIds = new Set<string>();
  const weeklyUserIds = new Set<string>();
  type WeeklyRsvpRow = {
    kind: "confirmed" | "waitlisted" | "cancelled";
    eventId: string;
    userId: string;
  };
  const weeklyRows: WeeklyRsvpRow[] = [];

  try {
    const createdSnap = await adminDb
      .collection("event_rsvps")
      .where("createdAt", ">=", startTs)
      .where("createdAt", "<=", endTs)
      .get();
    for (const doc of createdSnap.docs) {
      const d = doc.data();
      const status = String(d.status || "").toUpperCase();
      const eventId = typeof d.eventId === "string" ? d.eventId : "";
      const userId = typeof d.userId === "string" ? d.userId : "";
      if (!eventId || !userId) continue;
      if (status === "CONFIRMED") {
        weeklyRows.push({ kind: "confirmed", eventId, userId });
        weeklyEventIds.add(eventId);
        weeklyUserIds.add(userId);
      } else if (status === "WAITLISTED") {
        weeklyRows.push({ kind: "waitlisted", eventId, userId });
        weeklyEventIds.add(eventId);
        weeklyUserIds.add(userId);
      }
    }
  } catch (e) {
    console.error("daily digest rsvp created", e);
  }

  try {
    const cancelledSnap = await adminDb
      .collection("event_rsvps")
      .where("cancelledAt", ">=", startTs)
      .where("cancelledAt", "<=", endTs)
      .get();
    for (const doc of cancelledSnap.docs) {
      const d = doc.data();
      const eventId = typeof d.eventId === "string" ? d.eventId : "";
      const userId = typeof d.userId === "string" ? d.userId : "";
      if (!eventId || !userId) continue;
      weeklyRows.push({ kind: "cancelled", eventId, userId });
      weeklyEventIds.add(eventId);
      weeklyUserIds.add(userId);
    }
  } catch (e) {
    console.error("daily digest rsvp cancelled", e);
  }

  // ── Admin audit ──────────────────────────────────────────────────────────
  type AuditRow = {
    action: string;
    adminUid: string;
    targetUid: string;
    meta: Record<string, unknown>;
  };
  const auditRows: AuditRow[] = [];
  try {
    const auditSnap = await adminDb
      .collection("adminAudit")
      .where("at", ">=", startTs)
      .where("at", "<=", endTs)
      .orderBy("at", "desc")
      .get();
    for (const doc of auditSnap.docs) {
      const d = doc.data();
      const action = typeof d.action === "string" ? d.action : "";
      if (!action) continue;
      const meta =
        d.meta && typeof d.meta === "object" && !Array.isArray(d.meta)
          ? (d.meta as Record<string, unknown>)
          : {};
      const adminUid = typeof d.adminUid === "string" ? d.adminUid : "";
      const targetUid = typeof d.targetUid === "string" ? d.targetUid : "";
      auditRows.push({ action, adminUid, targetUid, meta });
      if (typeof meta.eventId === "string" && meta.eventId) weeklyEventIds.add(meta.eventId);
      if (adminUid) weeklyUserIds.add(adminUid);
      if (targetUid) weeklyUserIds.add(targetUid);
    }
  } catch (e) {
    console.error("daily digest adminAudit", e);
  }

  // ── Featured registrations ───────────────────────────────────────────────
  type FeaturedRow = {
    kind: "new" | "pending" | "refund";
    eventId: string;
    name: string;
    paidUsd: number;
    refundedUsd: number;
  };
  const featuredRows: FeaturedRow[] = [];
  const featuredEventIds = new Set<string>();
  try {
    let regsSnap;
    try {
      regsSnap = await adminDb
        .collectionGroup("event_registrations")
        .where("registeredAt", ">=", startTs)
        .where("registeredAt", "<=", endTs)
        .get();
    } catch {
      regsSnap = await adminDb.collectionGroup("event_registrations").get();
    }
    // Pending payment / refunds may fall outside the registeredAt window — second pass.
    let allRegsForStatus = regsSnap;
    try {
      allRegsForStatus = await adminDb.collectionGroup("event_registrations").get();
    } catch {
      // keep first snap
    }

    const seenPending = new Set<string>();
    const seenRefund = new Set<string>();

    for (const doc of regsSnap.docs) {
      const d = doc.data() as Record<string, unknown>;
      if (d.isDraft === true) continue;
      const registeredAt = toDate(d.registeredAt);
      if (!inRange(registeredAt, start, end)) continue;
      const eventId = eventIdFromRegistrationPath(doc.ref.path) || "";
      if (eventId) featuredEventIds.add(eventId);
      featuredRows.push({
        kind: "new",
        eventId,
        name: registrationName(d),
        paidUsd: dollarsFromCents(d.stripeAmountPaid),
        refundedUsd: 0,
      });
    }

    for (const doc of allRegsForStatus.docs) {
      const d = doc.data() as Record<string, unknown>;
      if (d.isDraft === true) continue;
      const eventId = eventIdFromRegistrationPath(doc.ref.path) || "";
      const status = String(d.status || "").toUpperCase();
      const payment = String(d.paymentStatus || "").toLowerCase();
      if (
        status === "PENDING_PAYMENT" ||
        payment === "pending_payment" ||
        payment === "pending"
      ) {
        if (!seenPending.has(doc.id)) {
          seenPending.add(doc.id);
          if (eventId) featuredEventIds.add(eventId);
          featuredRows.push({
            kind: "pending",
            eventId,
            name: registrationName(d),
            paidUsd: 0,
            refundedUsd: 0,
          });
        }
      }
      const refundedAt = toDate(d.refundedAt);
      if (inRange(refundedAt, start, end) && !seenRefund.has(doc.id)) {
        seenRefund.add(doc.id);
        if (eventId) featuredEventIds.add(eventId);
        featuredRows.push({
          kind: "refund",
          eventId,
          name: registrationName(d),
          paidUsd: 0,
          refundedUsd: dollarsFromCents(d.stripeAmountRefunded),
        });
      }
    }
  } catch (e) {
    console.error("daily digest featured regs", e);
  }

  // ── Token transactions ───────────────────────────────────────────────────
  type TokenRow = {
    kind: "purchase" | "held" | "refunded" | "admin";
    userId: string;
    amount: number;
    usd: number;
    eventId: string;
    description: string;
  };
  const tokenRows: TokenRow[] = [];
  try {
    const txSnap = await adminDb
      .collection("token_transactions")
      .where("createdAt", ">=", startTs)
      .where("createdAt", "<=", endTs)
      .get();
    for (const doc of txSnap.docs) {
      const d = doc.data();
      const amount = Math.abs(Number(d.amount) || 0);
      const reason = String(d.reason || "");
      const type = String(d.type || "").toUpperCase();
      const userId = typeof d.userId === "string" ? d.userId : "";
      const eventId = typeof d.eventId === "string" ? d.eventId : "";
      const description = typeof d.description === "string" ? d.description : "";
      if (userId) weeklyUserIds.add(userId);
      if (eventId) weeklyEventIds.add(eventId);

      if (
        reason === "package_purchase" ||
        reason === "unit_purchase" ||
        reason === "purchase" ||
        reason === "auto_replenish" ||
        reason === "token_request"
      ) {
        if (type === "CREDIT") {
          tokenRows.push({
            kind: "purchase",
            userId,
            amount,
            usd: dollarsFromCents(d.stripeAmountPaid),
            eventId,
            description,
          });
        }
      }
      if (reason === "rsvp_hold" && type === "DEBIT") {
        tokenRows.push({ kind: "held", userId, amount, usd: 0, eventId, description });
      }
      if (
        (reason === "rsvp_cancel_refund" || reason === "rsvp_settle_refund") &&
        type === "CREDIT"
      ) {
        tokenRows.push({ kind: "refunded", userId, amount, usd: 0, eventId, description });
      }
      if (reason === "admin_adjust") {
        const signed = type === "DEBIT" ? -amount : amount;
        tokenRows.push({
          kind: "admin",
          userId,
          amount: signed,
          usd: 0,
          eventId,
          description,
        });
      }
    }
  } catch (e) {
    console.error("daily digest tokens", e);
  }

  // ── Shop orders ──────────────────────────────────────────────────────────
  type ShopRow = { kind: "placed" | "refunded" | "capture_failed"; line: string };
  const shopRows: ShopRow[] = [];
  try {
    let shopSnap;
    try {
      shopSnap = await adminDb
        .collection("shopOrders")
        .where("createdAt", ">=", startTs)
        .where("createdAt", "<=", endTs)
        .get();
    } catch {
      shopSnap = await adminDb.collection("shopOrders").limit(500).get();
    }

    const seenShop = new Set<string>();
    for (const doc of shopSnap.docs) {
      const d = doc.data() as Record<string, unknown>;
      if (d.paymentStatus === "pending_checkout") continue;
      const createdAt = toDate(d.createdAt);
      if (inRange(createdAt, start, end)) {
        shopRows.push({ kind: "placed", line: shopLineSummary(d) });
        seenShop.add(`${doc.id}:placed`);
      }
    }

    // Catch refunds / capture failures updated today (may have been placed earlier)
    try {
      const recent = await adminDb
        .collection("shopOrders")
        .orderBy("updatedAt", "desc")
        .limit(300)
        .get();
      for (const doc of recent.docs) {
        const d = doc.data() as Record<string, unknown>;
        const updatedAt = toDate(d.updatedAt);
        if (!inRange(updatedAt, start, end)) continue;
        if (d.paymentStatus === "refunded" && !seenShop.has(`${doc.id}:refunded`)) {
          shopRows.push({ kind: "refunded", line: shopLineSummary(d) });
          seenShop.add(`${doc.id}:refunded`);
        }
        if (d.paymentStatus === "capture_failed" && !seenShop.has(`${doc.id}:capture`)) {
          shopRows.push({ kind: "capture_failed", line: shopLineSummary(d) });
          seenShop.add(`${doc.id}:capture`);
        }
      }
    } catch {
      // ignore missing index / empty
    }
  } catch (e) {
    console.error("daily digest shop", e);
  }

  // ── Currently frozen + overdue weeks ─────────────────────────────────────
  const frozenMembers: string[] = [];
  try {
    const frozenSnap = await adminDb
      .collection("users")
      .where("billingFrozen", "==", true)
      .get();
    for (const doc of frozenSnap.docs) {
      const d = doc.data() as Record<string, unknown>;
      const name = nameFromUserData(d);
      const email = typeof d.email === "string" ? d.email : "";
      frozenMembers.push(email ? `${name} (${email})` : name);
    }
  } catch (e) {
    console.error("daily digest frozen users", e);
  }

  const overdueEvents: string[] = [];
  try {
    const eventsSnap = await adminDb
      .collection("events")
      .where("category", "==", "WEEKLY_SPORTS")
      .get();
    const now = new Date();
    for (const doc of eventsSnap.docs) {
      const data = doc.data();
      if (
        weeklyOccurrenceOverdue(
          {
            category: data.category,
            status: data.status,
            startTime: data.startTime,
            endTime: data.endTime,
          },
          now
        )
      ) {
        overdueEvents.push(weeklyEventTraceLabel(data));
      }
    }
  } catch (e) {
    console.error("daily digest overdue", e);
  }

  // ── Hydrate names ────────────────────────────────────────────────────────
  for (const id of featuredEventIds) weeklyEventIds.add(id);
  const [users, eventLabels] = await Promise.all([
    hydrateUsers(adminDb, [...weeklyUserIds]),
    hydrateEvents(adminDb, [...weeklyEventIds, ...featuredEventIds]),
  ]);

  // Weekly items
  {
    let total = 0;
    for (const row of weeklyRows) {
      total += 1;
      const who = users.get(row.userId)?.name || row.userId;
      const event = eventLabels.get(row.eventId) || row.eventId;
      const prefix =
        row.kind === "confirmed"
          ? "Confirmed RSVP"
          : row.kind === "waitlisted"
            ? "Waitlisted RSVP"
            : "RSVP cancelled";
      pushCapped(summary.weekly.items, `${prefix}: ${who} — ${event}`);
    }
    for (const row of auditRows) {
      if (row.action === "weekly.finalize") {
        total += 1;
        const eventId = typeof row.meta.eventId === "string" ? row.meta.eventId : "";
        const event = eventId ? eventLabels.get(eventId) || eventId : "unknown event";
        pushCapped(summary.weekly.items, `Finalized: ${event}`);
      }
      if (row.action === "weekly.cancel_event") {
        total += 1;
        const eventId = typeof row.meta.eventId === "string" ? row.meta.eventId : "";
        const event = eventId ? eventLabels.get(eventId) || eventId : "unknown event";
        pushCapped(summary.weekly.items, `Event cancelled: ${event}`);
      }
    }
    cappedNote(summary.weekly.items, total);
  }

  // Featured items
  {
    let total = 0;
    for (const row of featuredRows) {
      total += 1;
      const event = row.eventId ? eventLabels.get(row.eventId) || row.eventId : "unknown event";
      if (row.kind === "new") {
        const paid = row.paidUsd > 0 ? ` (${money(row.paidUsd)})` : "";
        pushCapped(summary.featured.items, `New registration: ${row.name} — ${event}${paid}`);
      } else if (row.kind === "pending") {
        pushCapped(summary.featured.items, `Pending payment: ${row.name} — ${event}`);
      } else {
        const ref = row.refundedUsd > 0 ? ` (${money(row.refundedUsd)})` : "";
        pushCapped(summary.featured.items, `Refund: ${row.name} — ${event}${ref}`);
      }
    }
    cappedNote(summary.featured.items, total);
  }

  // Token items
  {
    let total = 0;
    for (const row of tokenRows) {
      total += 1;
      const who = row.userId ? users.get(row.userId)?.name || row.userId : "Unknown member";
      const event = row.eventId ? eventLabels.get(row.eventId) || row.eventId : "";
      if (row.kind === "purchase") {
        const usd = row.usd > 0 ? ` (${money(row.usd)})` : "";
        pushCapped(
          summary.tokens.items,
          `Purchased/replenished +${row.amount}: ${who}${usd}`
        );
      } else if (row.kind === "held") {
        pushCapped(
          summary.tokens.items,
          `Hold ${row.amount}: ${who}${event ? ` — ${event}` : ""}`
        );
      } else if (row.kind === "refunded") {
        pushCapped(
          summary.tokens.items,
          `Refunded ${row.amount}: ${who}${event ? ` — ${event}` : ""}`
        );
      } else {
        const signed = row.amount >= 0 ? `+${row.amount}` : String(row.amount);
        pushCapped(summary.tokens.items, `Admin adjustment ${signed}: ${who}`);
      }
    }
    cappedNote(summary.tokens.items, total);
  }

  // Shop items
  {
    let total = 0;
    for (const row of shopRows) {
      total += 1;
      const prefix =
        row.kind === "placed"
          ? "Order placed"
          : row.kind === "refunded"
            ? "Order refunded"
            : "Capture failed";
      pushCapped(summary.shop.items, `${prefix}: ${row.line}`);
    }
    cappedNote(summary.shop.items, total);
  }

  // Billing items
  {
    let total = 0;
    for (const row of auditRows) {
      if (
        row.action === "billing.freeze_dispute" ||
        row.action === "billing.freeze_manual"
      ) {
        total += 1;
        const who = resolvePartyName(row.targetUid, users);
        const kind = row.action === "billing.freeze_dispute" ? "dispute" : "manual";
        pushCapped(summary.billing.items, `Frozen (${kind}): ${who}`);
      }
      if (row.action === "billing.unfreeze") {
        total += 1;
        pushCapped(summary.billing.items, `Unfrozen: ${resolvePartyName(row.targetUid, users)}`);
      }
      if (row.action === "billing.dispute_updated") {
        total += 1;
        pushCapped(
          summary.billing.items,
          `Dispute updated: ${resolvePartyName(row.targetUid, users)}`
        );
      }
    }
    for (const m of frozenMembers) {
      total += 1;
      pushCapped(summary.billing.items, `Currently frozen: ${m}`);
    }
    cappedNote(summary.billing.items, total);
  }

  // Admin activity — every action with detail
  {
    let total = 0;
    for (const row of auditRows) {
      total += 1;
      pushCapped(
        summary.adminActivity.items,
        auditDetailLine({
          action: row.action,
          adminName: resolvePartyName(row.adminUid, users),
          targetName: resolvePartyName(row.targetUid, users),
          targetUid: row.targetUid,
          meta: row.meta,
          eventLabels,
        })
      );
    }
    cappedNote(summary.adminActivity.items, total);
  }

  // Needs attention — named lists
  for (const label of overdueEvents) {
    summary.needsAttention.push(`Overdue weekly event needs finalize/cancel: ${label}`);
  }
  for (const row of featuredRows.filter((r) => r.kind === "pending")) {
    const event = row.eventId ? eventLabels.get(row.eventId) || row.eventId : "unknown event";
    summary.needsAttention.push(`Pending payment: ${row.name} — ${event}`);
  }
  for (const row of shopRows.filter((r) => r.kind === "capture_failed")) {
    summary.needsAttention.push(`Shop capture failed: ${row.line}`);
  }
  for (const m of frozenMembers) {
    summary.needsAttention.push(`Billing-frozen wallet: ${m}`);
  }

  return summary;
}
