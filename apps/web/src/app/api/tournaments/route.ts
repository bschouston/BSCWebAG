import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  isPracticeTournament,
  livePageTitle,
  registrationNavTitle,
} from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin, verifyAuth } from "@/lib/auth/server-auth";
import {
  scoringFieldsForNewTournament,
  tournamentErrorResponse,
  tournamentTrackerSettingsDoc,
  tournamentTrackerSettingsRef,
} from "@bsc/shared/server";
import { cloneTournamentForPractice } from "@/lib/practice-tournament";

export const dynamic = "force-dynamic";

async function resolveTournamentNames(
  adminDb: FirebaseFirestore.Firestore,
  tournaments: Array<Record<string, unknown> & { id: string }>
) {
  const eventIds = [
    ...new Set(
      tournaments
        .map((t) => (typeof t.eventId === "string" ? t.eventId.trim() : ""))
        .filter(Boolean)
    ),
  ];
  const events = new Map<
    string,
    { title: string; registrationFormType?: string }
  >();
  if (eventIds.length > 0) {
    const refs = eventIds.map((id) => adminDb.collection("events").doc(id));
    // getAll is capped; tournament lists are small.
    const snaps = await adminDb.getAll(...refs);
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const data = snap.data() as {
        title?: unknown;
        registrationFormType?: unknown;
      };
      const title = String(data?.title ?? "").trim();
      if (!title) continue;
      events.set(snap.id, {
        title,
        registrationFormType:
          typeof data.registrationFormType === "string"
            ? data.registrationFormType
            : undefined,
      });
    }
  }

  return tournaments.map((t) => {
    const eventId = typeof t.eventId === "string" ? t.eventId.trim() : "";
    const linked = eventId ? events.get(eventId) : undefined;
    const raw = String(linked?.title ?? t.name ?? "Tournament");
    const statTrackerId =
      typeof t.statTrackerId === "string" ? t.statTrackerId : undefined;
    if (typeof t.archivedTitle === "string") return { ...t, name: t.archivedTitle };
    return {
      ...t,
      name: livePageTitle(
        registrationNavTitle(raw, linked?.registrationFormType),
        statTrackerId
      ),
    };
  });
}

export async function GET(req: NextRequest) {
  // Admins can list every tournament; everyone else sees only public live ones.
  const decoded = await verifyAuth(req);

  const adminDb = getAdminDb();
  const status = new URL(req.url).searchParams.get("status");

  try {
    // Role comes from Firestore because custom claims may be missing.
    const role = decoded
      ? ((await adminDb.collection("users").doc(decoded.uid).get()).data()?.role as
          | string
          | undefined)
      : undefined;

    // Avoid requiring composite indexes by not combining where(status) + orderBy(createdAt).
    // We fetch and sort in-memory instead.
    let query: FirebaseFirestore.Query<FirebaseFirestore.DocumentData> =
      adminDb.collection("tournaments");

    const isAdmin = role === "ADMIN" || role === "SUPER_ADMIN";

    if (!isAdmin) {
      // unauthenticated/public: only active
      query = adminDb
        .collection("tournaments")
        .where("status", "==", "ACTIVE");
    } else if (status) {
      query = adminDb
        .collection("tournaments")
        .where("status", "==", status);
    }

    const snap = await query.get();
    const visibleDocs = isAdmin
      ? snap.docs
      : snap.docs.filter((d) => d.data().publicLiveEnabled !== false && !isPracticeTournament(d.data()));
    const tournaments = visibleDocs.map((d) => {
      const data = d.data() as any;
      return {
        id: d.id,
        ...data,
        createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? null,
        updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() ?? null,
      };
    });

    tournaments.sort((a: any, b: any) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
      const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
      return tb - ta;
    });

    const withDisplayNames = await resolveTournamentNames(adminDb, tournaments);
    return NextResponse.json({ tournaments: withDisplayNames });
  } catch (err) {
    console.error("List tournaments error", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;

  const adminDb = getAdminDb();
  try {
    const body = (await req.json()) as any;
    const name = String(body?.name ?? "").trim();
    // Creating a tournament should create/publish a Live page by default.
    const status = String(body?.status ?? "ACTIVE").trim();
    const allowedStatus = ["DRAFT", "ACTIVE"] as const;
    if (!allowedStatus.includes(status as (typeof allowedStatus)[number])) {
      return NextResponse.json(
        { error: "status must be DRAFT or ACTIVE" },
        { status: 400 }
      );
    }
    const practice = body?.practice === true;
    const cloneFrom = String(body?.cloneFrom ?? "").trim();
    if (cloneFrom && !practice) {
      return NextResponse.json({ error: "Only a practice tournament can clone another tournament." }, { status: 400 });
    }

    let statTrackerId = String(body?.statTrackerId ?? "").trim();
    let sourceSettings: Record<string, unknown> | null = null;
    let sourceFields: Record<string, unknown> | null = null;
    if (cloneFrom) {
      const sourceSnap = await adminDb.collection("tournaments").doc(cloneFrom).get();
      if (!sourceSnap.exists) {
        return NextResponse.json({ error: "Tournament to clone was not found" }, { status: 404 });
      }
      const source = sourceSnap.data() ?? {};
      statTrackerId = String(source.statTrackerId ?? "").trim();
      const scoring = statTrackerId ? await scoringFieldsForNewTournament(adminDb, statTrackerId) : null;
      sourceFields = {
        ...(scoring?.fields ?? {}),
        statTrackerId,
        engine: source.engine ?? scoring?.fields.engine ?? null,
        statTrackerVersion: source.statTrackerVersion ?? scoring?.tracker.version ?? null,
        standingsConfig: source.standingsConfig ?? scoring?.fields.standingsConfig ?? null,
      };
      const settingsSnap = await tournamentTrackerSettingsRef(adminDb, cloneFrom).get();
      if (!settingsSnap.exists) {
        return NextResponse.json({ error: "That tournament has no saved tracker settings to clone." }, { status: 409 });
      }
      sourceSettings = settingsSnap.data() as Record<string, unknown>;
    }

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }
    if (!statTrackerId) {
      return NextResponse.json({ error: "statTrackerId is required" }, { status: 400 });
    }
    const created = sourceFields
      ? { fields: sourceFields, config: null }
      : await scoringFieldsForNewTournament(adminDb, statTrackerId);

    const now = Timestamp.now();
    const ref = adminDb.collection("tournaments").doc();
    const batch = adminDb.batch();
    batch.set(ref, {
      name,
      status,
      statTrackerVersion:
        body?.statTrackerVersion ??
        ("statTrackerVersion" in created.fields ? created.fields.statTrackerVersion : null) ??
        null,
      ...created.fields,
      publicLiveEnabled: practice ? false : status === "ACTIVE",
      publicIframeEmbedHtml: null,
      ownPasscode: true,
      ...(practice ? { practice: true } : {}),
      createdAt: now,
      updatedAt: now,
      createdBy: user.uid,
    });
    batch.set(
      tournamentTrackerSettingsRef(adminDb, ref.id),
      sourceSettings ?? tournamentTrackerSettingsDoc(created.config!)
    );
    await batch.commit();

    if (cloneFrom) await cloneTournamentForPractice(adminDb, cloneFrom, ref.id);

    return NextResponse.json({ id: ref.id });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Create tournament error", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

