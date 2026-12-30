"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { RegistrationClientTable } from "./client-table";
import { RegistrationCsvExportButton } from "@/components/admin/registration-csv-export-button";
import { useAuth } from "@/lib/auth-context";
import type { RegistrationFormField, RegistrationFormSection } from "@/lib/registration-forms/types";
import {
    registrationIsConfirmed,
    registrationIsWaitlisted,
} from "@/lib/registration-status";

type RosterRow = {
    id: string;
    status?: string;
    paymentStatus?: string;
    registeredAt: string | null;
};

type Roster = {
    eventTitle: string | null;
    registrations: RosterRow[];
    formFields: RegistrationFormField[] | null;
    formSections: RegistrationFormSection[] | null;
};

export default function EventRegistrationsPage() {
    const { id: eventId } = useParams<{ id: string }>();
    const { user } = useAuth();
    const [roster, setRoster] = useState<Roster | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!user || !eventId) return;
        let cancelled = false;
        (async () => {
            try {
                const token = await user.getIdToken();
                const res = await fetch(
                    `/api/admin/events/${encodeURIComponent(eventId)}/registrations/roster`,
                    { headers: { Authorization: `Bearer ${token}` } }
                );
                if (!res.ok) {
                    throw new Error(
                        res.status === 404 ? "Event not found." : "Could not load registrations."
                    );
                }
                const data = (await res.json()) as Roster;
                if (!cancelled) setRoster(data);
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : "Could not load registrations.");
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [user, eventId]);

    if (error) {
        return (
            <div className="max-w-7xl mx-auto p-4 md:p-8 space-y-4">
                <p role="alert" className="text-foreground">{error}</p>
                <Button variant="outline" asChild>
                    <Link href="/admin/events">Back to events</Link>
                </Button>
            </div>
        );
    }

    if (!roster) {
        return (
            <div className="flex items-center justify-center min-h-[40vh]">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" aria-label="Loading" />
            </div>
        );
    }

    const { registrations } = roster;
    const confirmedCount = registrations.filter((r) => registrationIsConfirmed(r)).length;
    const waitlistCount = registrations.filter((r) => registrationIsWaitlisted(r)).length;

    // CSV export uses the same list shown in the table so counts match.
    const exportRegs = registrations.map((r) => ({
        ...r,
        id: r.id,
        status: r.status,
        createdAt: r.registeredAt ?? null,
    }));

    return (
        <div className="space-y-6 max-w-7xl mx-auto p-4 md:p-8">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <div>
                    <div className="flex items-center gap-4 mb-2">
                        <Button variant="outline" size="icon" asChild>
                            <Link href="/admin/events">
                                <ArrowLeft className="w-4 h-4" />
                            </Link>
                        </Button>
                        <h1 className="text-3xl font-bold tracking-tight">Registrations</h1>
                    </div>
                    <p className="text-muted-foreground ml-14">
                        {roster.eventTitle} — {confirmedCount} confirmed
                        {waitlistCount > 0 ? ` · ${waitlistCount} waitlisted` : ""}.
                    </p>
                </div>
                <RegistrationCsvExportButton
                    eventTitle={roster.eventTitle ?? "event"}
                    registrations={exportRegs}
                    formFields={roster.formFields ?? undefined}
                    formSections={roster.formSections ?? undefined}
                    className="bg-[#1a3556] text-white dark:bg-[#ffd700] dark:text-[#122540]"
                />
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>Signup Roster</CardTitle>
                    <CardDescription>All participants who submitted the custom registration form.</CardDescription>
                </CardHeader>
                <CardContent>
                    <RegistrationClientTable registrations={registrations} eventId={eventId} />
                </CardContent>
            </Card>
        </div>
    );
}
