import "server-only";
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { memberFullName } from "@/lib/member-name";
import { chicagoTimeLabel, weeklyEventTraceLabel, weeklyRsvpWindow } from "@/lib/weekly-rsvp";
import { eventPagePath } from "@/lib/calendar-urls";
import { notifyWeeklyRsvpOpened } from "@/lib/notify";
import { weeklyTokenHoldAmounts } from "@/lib/weekly-tokens";

const WAVE_B_DELAY_MS = 24 * 60 * 60 * 1000;
const REGULARS_LOOKBACK = 3;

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
  return null;
}

function minCapacityOf(data: Record<string, unknown>): number {
  const n = Number(data.minCapacity);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

type Subscriber = { uid: string; email: string; name: string };

async function loadSportSubscribers(
  adminDb: Firestore,
  sportId: string
): Promise<Subscriber[]> {
  const usersSnap = await adminDb.collection("users").get();
  const out: Subscriber[] = [];
  for (const doc of usersSnap.docs) {
    const d = doc.data();
    const email = typeof d.email === "string" ? d.email.trim() : "";
    if (!email) continue;
    const sports = d.playerProfile?.sports;
    if (!sports || typeof sports !== "object") continue;
    const entry = (sports as Record<string, { notifyRsvpOpen?: unknown }>)[sportId];
    if (!entry || entry.notifyRsvpOpen !== true) continue;
    out.push({
      uid: doc.id,
      email,
      name: memberFullName({
        firstName: typeof d.firstName === "string" ? d.firstName : null,
        lastName: typeof d.lastName === "string" ? d.lastName : null,
        displayName: typeof d.displayName === "string" ? d.displayName : null,
      }),
    });
  }
  return out;
}

async function activeRsvpUserIds(adminDb: Firestore, eventId: string): Promise<Set<string>> {
  const snap = await adminDb.collection("event_rsvps").where("eventId", "==", eventId).get();
  const ids = new Set<string>();
  for (const doc of snap.docs) {
    const d = doc.data();
    const status = String(d.status || "").toUpperCase();
    if (status !== "CONFIRMED" && status !== "WAITLISTED") continue;
    if (typeof d.userId === "string" && d.userId) ids.add(d.userId);
  }
  return ids;
}

/** User ids with a confirmed RSVP on ≥1 of the last N completed weeks for this sport. */
export async function regularUserIdsForSport(
  adminDb: Firestore,
  sportId: string,
  beforeStart: Date
): Promise<Set<string>> {
  let priorIds: string[] = [];
  try {
    const snap = await adminDb
      .collection("events")
      .where("category", "==", "WEEKLY_SPORTS")
      .where("sportId", "==", sportId)
      .where("status", "==", "COMPLETED")
      .where("startTime", "<", Timestamp.fromDate(beforeStart))
      .orderBy("startTime", "desc")
      .limit(REGULARS_LOOKBACK)
      .get();
    priorIds = snap.docs.map((d) => d.id);
  } catch {
    const snap = await adminDb
      .collection("events")
      .where("category", "==", "WEEKLY_SPORTS")
      .where("sportId", "==", sportId)
      .get();
    priorIds = snap.docs
      .filter((doc) => {
        const d = doc.data();
        if (d.status !== "COMPLETED") return false;
        const start = toDate(d.startTime);
        return Boolean(start && start.getTime() < beforeStart.getTime());
      })
      .sort((a, b) => {
        const sa = toDate(a.data().startTime)?.getTime() ?? 0;
        const sb = toDate(b.data().startTime)?.getTime() ?? 0;
        return sb - sa;
      })
      .slice(0, REGULARS_LOOKBACK)
      .map((d) => d.id);
  }

  const regulars = new Set<string>();
  for (const eventId of priorIds) {
    const rsvps = await adminDb.collection("event_rsvps").where("eventId", "==", eventId).get();
    for (const r of rsvps.docs) {
      const d = r.data();
      if (String(d.status || "").toUpperCase() !== "CONFIRMED") continue;
      if (typeof d.userId === "string" && d.userId) regulars.add(d.userId);
    }
  }
  return regulars;
}

async function sendWave(opts: {
  adminDb: Firestore;
  eventId: string;
  data: Record<string, unknown>;
  recipients: Subscriber[];
  wave: "A" | "B";
}): Promise<number> {
  const { data, recipients, wave } = opts;
  if (recipients.length === 0) return 0;

  const start = toDate(data.startTime);
  const startLabel = start ? chicagoTimeLabel(start) : "";
  const eventTitle = weeklyEventTraceLabel(data);
  const locationLabel =
    (typeof data.locationId === "string" && data.locationId.trim()) || "TBA";
  const hold = weeklyTokenHoldAmounts({
    tokensMin: typeof data.tokensMin === "number" ? data.tokensMin : Number(data.tokensMin) || 0,
    tokensMax: typeof data.tokensMax === "number" ? data.tokensMax : Number(data.tokensMax) || 0,
  });
  const costLabel = hold.hasRange
    ? `${hold.hold} token${hold.hold === 1 ? "" : "s"} (final may be as low as ${hold.leastCharge})`
    : `${hold.hold} token${hold.hold === 1 ? "" : "s"}`;
  const slug = typeof data.slug === "string" ? data.slug : null;
  const rsvpPath = eventPagePath(
    { id: opts.eventId, slug, category: "WEEKLY_SPORTS" },
    { hash: "rsvp" }
  );
  const sportId = typeof data.sportId === "string" ? data.sportId : "";

  let sent = 0;
  for (const r of recipients) {
    try {
      await notifyWeeklyRsvpOpened({
        to: r.email,
        name: r.name,
        eventTitle,
        startLabel,
        locationLabel,
        costLabel,
        sportId,
        rsvpUrlPath: rsvpPath,
        wave,
      });
      sent += 1;
    } catch (e) {
      console.error("rsvp open notify", opts.eventId, r.email, e);
    }
  }
  return sent;
}

export type RsvpOpenNotifyResult = {
  waveA: number;
  waveASkipped: number;
  waveB: number;
  waveBSkipped: number;
};

/**
 * Staged RSVP-open emails for weekly events:
 * Wave A at open → regulars; Wave B ~24h after Wave A if still under minCapacity.
 */
export async function processWeeklyRsvpOpenNotifications(
  adminDb: Firestore,
  now = new Date()
): Promise<RsvpOpenNotifyResult> {
  const result: RsvpOpenNotifyResult = {
    waveA: 0,
    waveASkipped: 0,
    waveB: 0,
    waveBSkipped: 0,
  };

  const eventsSnap = await adminDb
    .collection("events")
    .where("category", "==", "WEEKLY_SPORTS")
    .get();

  for (const doc of eventsSnap.docs) {
    const data = doc.data();
    if (data.status === "CANCELLED" || data.status === "COMPLETED") continue;

    const window = weeklyRsvpWindow({
      category: data.category,
      status: data.status,
      rsvpOpensAt: data.rsvpOpensAt,
      rsvpClosesAt: data.rsvpClosesAt,
      rsvpManualOverride: data.rsvpManualOverride ?? null,
    });
    if (window !== "open") continue;

    const sportId = typeof data.sportId === "string" ? data.sportId.trim() : "";
    if (!sportId) continue;

    const confirmed = Number(data.confirmedCount) || 0;
    const minCapacity = minCapacityOf(data);
    const start = toDate(data.startTime) ?? now;

    // ── Wave A ─────────────────────────────────────────────────────────────
    if (!data.rsvpOpenNotifyWaveAAt) {
      if (confirmed >= minCapacity) {
        await doc.ref.update({
          rsvpOpenNotifyWaveAAt: FieldValue.serverTimestamp(),
          rsvpOpenNotifyWaveASkip: "at_min",
        });
        result.waveASkipped += 1;
      } else {
        const [subscribers, alreadyRsvpd, regulars] = await Promise.all([
          loadSportSubscribers(adminDb, sportId),
          activeRsvpUserIds(adminDb, doc.id),
          regularUserIdsForSport(adminDb, sportId, start),
        ]);
        const recipients = subscribers.filter(
          (s) => regulars.has(s.uid) && !alreadyRsvpd.has(s.uid)
        );
        const sent = await sendWave({
          adminDb,
          eventId: doc.id,
          data,
          recipients,
          wave: "A",
        });
        await doc.ref.update({
          rsvpOpenNotifyWaveAAt: FieldValue.serverTimestamp(),
          rsvpOpenNotifyWaveASent: sent,
        });
        result.waveA += sent;
      }
      continue; // don't also run Wave B in the same pass right after claiming A
    }

    // ── Wave B ─────────────────────────────────────────────────────────────
    if (data.rsvpOpenNotifyWaveBAt) continue;

    const waveAAt = toDate(data.rsvpOpenNotifyWaveAAt);
    if (!waveAAt || now.getTime() < waveAAt.getTime() + WAVE_B_DELAY_MS) continue;

    if (confirmed >= minCapacity) {
      await doc.ref.update({
        rsvpOpenNotifyWaveBAt: FieldValue.serverTimestamp(),
        rsvpOpenNotifyWaveBSkip: "at_min",
      });
      result.waveBSkipped += 1;
      continue;
    }

    const [subscribers, alreadyRsvpd, regulars] = await Promise.all([
      loadSportSubscribers(adminDb, sportId),
      activeRsvpUserIds(adminDb, doc.id),
      regularUserIdsForSport(adminDb, sportId, start),
    ]);
    const recipients = subscribers.filter(
      (s) => !regulars.has(s.uid) && !alreadyRsvpd.has(s.uid)
    );
    const sent = await sendWave({
      adminDb,
      eventId: doc.id,
      data,
      recipients,
      wave: "B",
    });
    await doc.ref.update({
      rsvpOpenNotifyWaveBAt: FieldValue.serverTimestamp(),
      rsvpOpenNotifyWaveBSent: sent,
    });
    result.waveB += sent;
  }

  return result;
}
