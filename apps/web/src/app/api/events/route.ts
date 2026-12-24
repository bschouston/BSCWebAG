import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";
import { SportEvent } from "@/types";
import { requireAdmin } from "@/lib/auth/server-auth";
import { Timestamp } from "firebase-admin/firestore";
import { resolveEventSlug } from "@/lib/events/slugify";
import { parseWeeklyTokenHold } from "@/lib/weekly-token-limits";
import { chicagoDayBounds, parseYmdParam } from "@/lib/ymd-range";
import { parseClubDateTime } from "@/lib/chicago-time";

export const dynamic = "force-dynamic";

/** Calendar range queries never include cancelled occurrences. */
const PUBLIC_CALENDAR_STATUSES = new Set(["PUBLISHED", "COMPLETED"]);
const CALENDAR_HIDDEN_STATUSES = new Set(["CANCELLED"]);

function eventStartMs(data: FirebaseFirestore.DocumentData): number | null {
    const iso = toIso(data.startTime);
    if (!iso) return null;
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? null : t;
}

function eventEndMs(data: FirebaseFirestore.DocumentData): number | null {
    const iso = toIso(data.endTime) ?? toIso(data.startTime);
    if (!iso) return null;
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? null : t;
}

/** True when the event interval overlaps the inclusive calendar range. */
function eventOverlapsRange(
    data: FirebaseFirestore.DocumentData,
    rangeStartMs: number,
    rangeEndMs: number
): boolean {
    const startMs = eventStartMs(data);
    const endMs = eventEndMs(data);
    if (startMs == null || endMs == null) return false;
    return startMs <= rangeEndMs && endMs >= rangeStartMs;
}

/** Club tournaments that start before the visible grid still belong on that month. */
const CALENDAR_OVERLAP_LOOKBACK_MS = 14 * 86_400_000;

/** Accept Firestore Timestamp, Date, or ISO string. */
function toIso(value: unknown): string | null {
    if (!value) return null;
    if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
        return (value as { toDate: () => Date }).toDate().toISOString();
    }
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "string" || typeof value === "number") {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
}

function serializeEvent(docId: string, data: FirebaseFirestore.DocumentData): SportEvent {
    const event = {
        id: docId,
        ...data,
        startTime: toIso(data.startTime),
        endTime: toIso(data.endTime),
        createdAt: toIso(data.createdAt),
        registrationStart: toIso(data.registrationStart),
        registrationEnd: toIso(data.registrationEnd),
        registrationsClosedAt: toIso(data.registrationsClosedAt),
        rsvpOpensAt: toIso(data.rsvpOpensAt),
        rsvpClosesAt: toIso(data.rsvpClosesAt),
        rsvpCancelClosesAt: toIso(data.rsvpCancelClosesAt),
        tokensSettledAt: toIso(data.tokensSettledAt),
        registrationInviteEnabled: data.registrationInviteEnabled === true,
    } as unknown as SportEvent & { registrationInviteToken?: unknown };
    delete event.registrationInviteToken;
    return event;
}

function toTimestamp(value: unknown): Timestamp | null {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(d.getTime()) ? null : Timestamp.fromDate(d);
}

export async function GET(request: Request) {
    try {
        const adminDb = getAdminDb();
        const adminAuth = getAdminAuth();
        const eventsRef = adminDb.collection("events");
        const authHeader = request.headers.get("Authorization");
        const url = new URL(request.url);
        const includePast = url.searchParams.get("includePast") === "1";
        const pastLookbackDays = Math.min(
            3650,
            Math.max(1, Number(url.searchParams.get("pastLookbackDays") || 14) || 14)
        );
        const rangeFrom = parseYmdParam(url.searchParams.get("from"));
        const rangeTo = parseYmdParam(url.searchParams.get("to"));
        const { start: rangeStart, end: rangeEnd } = chicagoDayBounds(rangeFrom, rangeTo);
        const useRange = Boolean(rangeStart && rangeEnd);
        const limitRaw = Number(url.searchParams.get("limit") || 0);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(2000, Math.floor(limitRaw)) : 0;
        let isAdmin = false;

        if (authHeader?.startsWith("Bearer ")) {
            const token = authHeader.split("Bearer ")[1];
            try {
                const decodedToken = await adminAuth.verifyIdToken(token);
                if (decodedToken.role === "ADMIN" || decodedToken.role === "SUPER_ADMIN") {
                    isAdmin = true;
                } else {
                    const userDoc = await adminDb.collection("users").doc(decodedToken.uid).get();
                    const userData = userDoc.data();
                    if (userData && (userData.role === "ADMIN" || userData.role === "SUPER_ADMIN")) {
                        isAdmin = true;
                    }
                }
            } catch {
                // Invalid token — treat as unauthenticated
            }
        }

        const byId = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();

        if (useRange && rangeStart && rangeEnd) {
            const lookbackStart = new Date(rangeStart.getTime() - CALENDAR_OVERLAP_LOOKBACK_MS);
            const startTs = Timestamp.fromDate(lookbackStart);
            const endTs = Timestamp.fromDate(rangeEnd);
            const rangeStartMs = rangeStart.getTime();
            const rangeEndMs = rangeEnd.getTime();
            try {
                const query = isAdmin
                    ? eventsRef
                          .where("startTime", ">=", startTs)
                          .where("startTime", "<=", endTs)
                          .orderBy("startTime", "asc")
                    : eventsRef
                          .where("isPublic", "==", true)
                          .where("startTime", ">=", startTs)
                          .where("startTime", "<=", endTs)
                          .orderBy("startTime", "asc");
                const snap = await query.get();
                for (const doc of snap.docs) {
                    const data = doc.data();
                    const status = String(data.status || "");
                    if (CALENDAR_HIDDEN_STATUSES.has(status)) continue;
                    if (!isAdmin && !PUBLIC_CALENDAR_STATUSES.has(status)) continue;
                    if (!eventOverlapsRange(data, rangeStartMs, rangeEndMs)) continue;
                    byId.set(doc.id, doc);
                }
            } catch (queryError: unknown) {
                const msg = queryError instanceof Error ? queryError.message : String(queryError);
                const code =
                    queryError && typeof queryError === "object" && "code" in queryError
                        ? (queryError as { code?: unknown }).code
                        : null;
                if (code === 9 || msg.includes("index")) {
                    const snap = isAdmin
                        ? await eventsRef.get()
                        : await eventsRef.where("isPublic", "==", true).get();
                    for (const doc of snap.docs) {
                        const d = doc.data();
                        const status = String(d.status || "");
                        if (CALENDAR_HIDDEN_STATUSES.has(status)) continue;
                        if (!isAdmin && !PUBLIC_CALENDAR_STATUSES.has(status)) continue;
                        if (!eventOverlapsRange(d, rangeStartMs, rangeEndMs)) continue;
                        byId.set(doc.id, doc);
                    }
                } else {
                    throw queryError;
                }
            }
        } else if (isAdmin && !includePast) {
            const lookbackStart = Timestamp.fromDate(
                new Date(Date.now() - pastLookbackDays * 86_400_000)
            );
            const [recentSnap, publishedWeeklySnap] = await Promise.all([
                eventsRef.where("startTime", ">=", lookbackStart).orderBy("startTime", "asc").get(),
                eventsRef
                    .where("category", "==", "WEEKLY_SPORTS")
                    .where("status", "==", "PUBLISHED")
                    .get(),
            ]);
            for (const doc of recentSnap.docs) byId.set(doc.id, doc);
            for (const doc of publishedWeeklySnap.docs) byId.set(doc.id, doc);
        } else if (isAdmin) {
            const snap = await eventsRef.orderBy("startTime", "asc").get();
            for (const doc of snap.docs) byId.set(doc.id, doc);
        } else {
            try {
                const snap = await eventsRef
                    .where("isPublic", "==", true)
                    .where("status", "==", "PUBLISHED")
                    .orderBy("startTime", "asc")
                    .get();
                for (const doc of snap.docs) byId.set(doc.id, doc);
            } catch (queryError: any) {
                if (queryError.code === 9 || queryError.message?.includes("index")) {
                    const snap = await eventsRef
                        .where("isPublic", "==", true)
                        .where("status", "==", "PUBLISHED")
                        .get();
                    for (const doc of snap.docs) byId.set(doc.id, doc);
                } else {
                    throw queryError;
                }
            }
        }

        const pausedBySeries = new Map<string, boolean>();
        if (isAdmin) {
            const seriesSnap = await adminDb.collection("weeklySeries").get();
            for (const s of seriesSnap.docs) {
                pausedBySeries.set(s.id, s.data().paused === true);
            }
        }

        let events = [...byId.values()].map((doc) => {
            const data = doc.data();
            const event = serializeEvent(doc.id, data);
            const seriesId = typeof data.seriesId === "string" ? data.seriesId : "";
            if (seriesId && pausedBySeries.has(seriesId)) {
                event.seriesPaused = pausedBySeries.get(seriesId) === true;
            }
            return event;
        });

        events.sort(
            (a, b) =>
                new Date(a.startTime as unknown as string).getTime() -
                new Date(b.startTime as unknown as string).getTime()
        );

        if (limit > 0 && events.length > limit) {
            events = events.slice(0, limit);
        }

        return NextResponse.json({
            events,
            includePast: isAdmin ? includePast : undefined,
            from: useRange ? rangeFrom : undefined,
            to: useRange ? rangeTo : undefined,
        });
    } catch (error) {
        console.error("Error fetching events:", error);
        return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const { error, user } = await requireAdmin(request as any);
    if (error) return error;

    try {
        const adminDb = getAdminDb();
        const body = await request.json();

        if (!body.title || !body.sportId || !body.startTime || !body.endTime) {
            return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
        }

        const slug = resolveEventSlug(body.slug, body.title);
        if (!slug) {
            return NextResponse.json({ error: "A valid slug is required" }, { status: 400 });
        }

        const slugConflict = await adminDb
            .collection("events")
            .where("slug", "==", slug)
            .limit(1)
            .get();
        if (!slugConflict.empty) {
            return NextResponse.json(
                { error: "This URL is already used by another event" },
                { status: 409 }
            );
        }

        let tokensMax: number;
        let tokensMin: number;
        try {
            tokensMax = parseWeeklyTokenHold(
                body.tokensMax ?? 0,
                "Token hold (max)"
            );
            tokensMin = parseWeeklyTokenHold(
                body.tokensMin ?? body.tokensMax ?? 0,
                "Token minimum"
            );
        } catch (err) {
            return NextResponse.json(
                { error: err instanceof Error ? err.message : "Invalid token hold" },
                { status: 400 }
            );
        }
        if (tokensMin > tokensMax) {
            return NextResponse.json(
                { error: "Token minimum cannot exceed the hold maximum" },
                { status: 400 }
            );
        }

        const startDate = parseClubDateTime(body.startTime);
        const endDate = parseClubDateTime(body.endTime);
        if (!startDate || !endDate) {
            return NextResponse.json({ error: "Invalid start or end time" }, { status: 400 });
        }

        const newEvent = {
            title: body.title,
            description: body.description ?? "",
            category: body.category ?? "WEEKLY_SPORTS",
            sportId: body.sportId,
            locationId: body.locationId ?? null,
            startTime: Timestamp.fromDate(startDate),
            endTime: Timestamp.fromDate(endDate),
            capacity: Number(body.capacity ?? 20),
            tokensMin,
            tokensMax,
            genderPolicy: body.genderPolicy ?? "ALL",
            status: body.status ?? "DRAFT",
            isPublic: body.isPublic ?? true,
            imageUrl: body.imageUrl ?? null,
            addressUrl: body.addressUrl ?? null,
            guestFee: body.guestFee ?? null,
            recurrenceRule: body.recurrenceRule === "NONE" ? null : body.recurrenceRule ?? null,
            registrationStart: toTimestamp(body.registrationStart),
            registrationEnd: toTimestamp(body.registrationEnd),
            customSignupUrl: body.customSignupUrl ?? null,
            registrationFormType: body.registrationFormType ?? null,
            registrationFormId: body.registrationFormId ?? null,
            slug,
            eventLocation: body.eventLocation ?? null,
            ageRestriction: body.ageRestriction ?? null,
            participationLocale: body.participationLocale ?? null,
            registrationFees: body.registrationFees ?? [],
            sponsorshipTiers: body.sponsorshipTiers ?? [],
            historyDetails: body.historyDetails ?? null,
            registrationDeadline: body.registrationDeadline ?? null,
            refundPolicy: body.refundPolicy ?? null,
            tournamentFormat: body.tournamentFormat ?? null,
            teamCap: body.teamCap ?? null,
            prizePool: body.prizePool ?? null,
            prizeNote: body.prizeNote ?? null,
            photoUrls: body.photoUrls ?? [],
            showLocation: body.showLocation ?? true,
            showGender: body.showGender ?? true,
            showAgeRestriction: body.showAgeRestriction ?? true,
            showLocale: body.showLocale ?? true,
            showRegistrationFees: body.showRegistrationFees ?? true,
            showSponsorshipTiers: body.showSponsorshipTiers ?? true,
            showPhotoGallery: body.showPhotoGallery ?? true,
            showHistory: body.showHistory ?? true,
            showRegistrationDeadline: body.showRegistrationDeadline ?? true,
            showRefundPolicy: body.showRefundPolicy ?? true,
            showTournamentFormat: body.showTournamentFormat ?? true,
            showTeamCap: body.showTeamCap ?? true,
            showPrizePool: body.showPrizePool ?? true,
            showDonation: body.showDonation ?? false,
            showRegisteredPlayers: body.showRegisteredPlayers ?? false,
            createdAt: Timestamp.now(),
            createdBy: user.uid,
        };

        const res = await adminDb.collection("events").add(newEvent);
        return NextResponse.json({ id: res.id, message: "Event created successfully" });
    } catch (error) {
        console.error("Create event error:", error);
        return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
}
