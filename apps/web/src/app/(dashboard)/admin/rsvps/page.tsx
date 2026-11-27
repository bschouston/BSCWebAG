"use client";

import { Suspense, useEffect, useState, Fragment } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { SportEvent } from "@/types";
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Users, CheckCircle2, Clock, Pencil, Trash2, Hourglass, Mail } from "lucide-react";
import {
    registrationIsConfirmed,
    registrationIsWaitlisted,
} from "@/lib/registration-status";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { RegistrationCsvExportButton } from "@/components/admin/registration-csv-export-button";
import { RegistrationInviteControls } from "@/components/admin/registration-invite-controls";
import type { RegistrationFormField, RegistrationFormSection } from "@/lib/registration-forms/types";

type PaymentStatus = "pending" | "pending_payment" | "partial" | "paid" | "waitlisted_no_payment";

interface Registration {
    id: string;
    eventId: string;
    status: string;
    attended?: boolean;
    waitlistPosition?: number | null;
    createdAt?: string;
    customDetails?: Record<string, any>;
    user?: {
        firstName?: string;
        lastName?: string;
        email?: string;
        photoURL?: string;
        skillLevels?: Record<string, string>;
    };
}

export default function ManageRegistrationsPage() {
    return (
        <Suspense
            fallback={
                <div className="flex items-center justify-center h-64">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
            }
        >
            <ManageRegistrationsInner />
        </Suspense>
    );
}

function ManageRegistrationsInner() {
    const { user } = useAuth();
    const searchParams = useSearchParams();
    const eventIdFromQuery = searchParams?.get("eventId") ?? "";
    const [events, setEvents] = useState<SportEvent[]>([]);
    const [selectedEventId, setSelectedEventId] = useState<string>("");
    const [registrations, setRegistrations] = useState<Registration[]>([]);
    const [loadingEvents, setLoadingEvents] = useState(true);
    const [loadingRegs, setLoadingRegs] = useState(false);
    const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
    const [loadingPayment, setLoadingPayment] = useState<Record<string, boolean>>({});
    const [loadingStatus, setLoadingStatus] = useState<Record<string, boolean>>({});
    const [loadingReminder, setLoadingReminder] = useState<Record<string, boolean>>({});
    const [reminderMsg, setReminderMsg] = useState<Record<string, string>>({});
    const [loadingPromote, setLoadingPromote] = useState<Record<string, boolean>>({});
    const [loadingCancelPromo, setLoadingCancelPromo] = useState<Record<string, boolean>>({});
    const [editOpen, setEditOpen] = useState(false);
    const [editRegId, setEditRegId] = useState<string | null>(null);
    const [editJson, setEditJson] = useState("");
    const [editError, setEditError] = useState<string | null>(null);
    const [savingEdit, setSavingEdit] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [deleteRegId, setDeleteRegId] = useState<string | null>(null);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [archiving, setArchiving] = useState<Record<string, boolean>>({});
    const [regsRefreshKey, setRegsRefreshKey] = useState(0);
    const [formFields, setFormFields] = useState<RegistrationFormField[] | undefined>();
    const [formSections, setFormSections] = useState<RegistrationFormSection[] | undefined>();

    // Fetch all events
    useEffect(() => {
        async function fetchEvents() {
            try {
                const token = await user?.getIdToken();
                const res = await fetch("/api/events?limit=500&includePast=1", {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                });
                const data = await res.json();
                // Featured/tournament form regs only — exclude weeklies and inactive events.
                const sorted: SportEvent[] = (data.events || [])
                    .filter(
                        (e: SportEvent) =>
                            e.category === "FEATURED_EVENTS" && e.status === "PUBLISHED"
                    )
                    .sort((a: SportEvent, b: SportEvent) => {
                        const aMs = a.startTime ? new Date(a.startTime as unknown as string).getTime() : 0;
                        const bMs = b.startTime ? new Date(b.startTime as unknown as string).getTime() : 0;
                        return bMs - aMs;
                    });
                setEvents(sorted);
                const fromQuery =
                    eventIdFromQuery && sorted.some((e) => e.id === eventIdFromQuery)
                        ? eventIdFromQuery
                        : "";
                if (fromQuery) setSelectedEventId(fromQuery);
                else if (sorted.length > 0) {
                    setSelectedEventId((prev) =>
                        prev && sorted.some((e) => e.id === prev) ? prev : sorted[0].id
                    );
                } else {
                    setSelectedEventId("");
                }
            } catch (err) {
                console.error(err);
            } finally {
                setLoadingEvents(false);
            }
        }
        fetchEvents();
    }, [user, eventIdFromQuery]);

    // Fetch registrations when event changes
    useEffect(() => {
        async function fetchRegistrations() {
            if (!selectedEventId || !user) return;
            setLoadingRegs(true);
            setExpandedRows({});
            try {
                const token = await user.getIdToken();
                // Include archived so we can show them in a separate section below.
                const res = await fetch(`/api/admin/rsvps?eventId=${selectedEventId}&includeArchived=1`, {
                    headers: { Authorization: `Bearer ${token}` },
                });
                const data = await res.json();
                setRegistrations(data.rsvps || []);
            } catch (err) {
                console.error(err);
            } finally {
                setLoadingRegs(false);
            }
        }
        fetchRegistrations();
    }, [selectedEventId, user, regsRefreshKey]);

    const toggleRow = (id: string) =>
        setExpandedRows(prev => ({ ...prev, [id]: !prev[id] }));

    const openEdit = (reg: Registration, e: React.MouseEvent) => {
        e.stopPropagation();
        const d = reg.customDetails || {};
        const editable = {
            firstName: d.firstName ?? "",
            lastName: d.lastName ?? "",
            email: d.email ?? "",
            whatsappNumber: d.whatsappNumber ?? "",
            its: d.its ?? "",
            jamaatAffiliation: d.jamaatAffiliation ?? "",
            dateOfBirth: d.dateOfBirth ?? "",
            studentStatus: d.studentStatus ?? "",
            tshirtSize: d.tshirtSize ?? "",
            heightFeet: d.heightFeet ?? "",
            heightInches: d.heightInches ?? "",
            weight: d.weight ?? "",
            instagramHandle: d.instagramHandle ?? "",
            isCaptain: d.isCaptain ?? "",
            playFrequency: d.playFrequency ?? "",
            strongestPosition: d.strongestPosition ?? "",
            skills: d.skills ?? undefined,
            injuries: d.injuries ?? "",
            draftPitch: d.draftPitch ?? "",
            iceFirstName: d.iceFirstName ?? "",
            iceLastName: d.iceLastName ?? "",
            icePhone: d.icePhone ?? "",
            foodAllergies: d.foodAllergies ?? "",
        };
        setEditRegId(reg.id);
        setEditJson(JSON.stringify(editable, null, 2));
        setEditError(null);
        setEditOpen(true);
    };

    const openDelete = (reg: Registration, e: React.MouseEvent) => {
        e.stopPropagation();
        setDeleteRegId(reg.id);
        setDeleteError(null);
        setDeleteOpen(true);
    };

    const saveEdit = async () => {
        if (!editRegId) return;
        setSavingEdit(true);
        setEditError(null);
        try {
            const parsed = JSON.parse(editJson);
            const token = await user?.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${editRegId}`,
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json",
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: JSON.stringify({ updates: parsed }),
                }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Failed to save changes");

            setRegistrations(prev =>
                prev.map(r =>
                    r.id === editRegId
                        ? { ...r, customDetails: { ...(r.customDetails || {}), ...parsed } }
                        : r
                )
            );
            setEditOpen(false);
        } catch (err: any) {
            setEditError(err?.message || "Invalid JSON");
        } finally {
            setSavingEdit(false);
        }
    };

    const confirmDelete = async () => {
        if (!deleteRegId) return;
        setDeleting(true);
        setDeleteError(null);
        try {
            const token = await user?.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${deleteRegId}`,
                {
                    method: "DELETE",
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Failed to delete registration");

            setRegistrations(prev => prev.filter(r => r.id !== deleteRegId));
            setDeleteOpen(false);
        } catch (err: any) {
            setDeleteError(err?.message || "Failed to delete");
        } finally {
            setDeleting(false);
        }
    };

    const toggleArchive = async (reg: Registration, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!reg.customDetails) return;
        const currentlyArchived = !!reg.customDetails?.archivedAt;
        const nextArchived = !currentlyArchived;
        setArchiving((prev) => ({ ...prev, [reg.id]: true }));
        try {
            const token = await user?.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${reg.id}`,
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json",
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: JSON.stringify({ archived: nextArchived }),
                }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Failed to archive");

            // Update local state so it moves between active/archived sections immediately.
            setRegistrations((prev) =>
                prev.map((r) => {
                    if (r.id !== reg.id) return r;
                    return {
                        ...r,
                        customDetails: {
                            ...(r.customDetails || {}),
                            archivedAt: nextArchived ? new Date().toISOString() : null,
                        },
                    };
                })
            );
        } catch (err) {
            console.error(err);
        } finally {
            setArchiving((prev) => ({ ...prev, [reg.id]: false }));
        }
    };

    const togglePayment = async (reg: Registration, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!reg.customDetails) return;
        const current: PaymentStatus = reg.customDetails?.paymentStatus || "pending";
        const next: PaymentStatus = current === "paid" ? "pending" : "paid";
        const currentPaymentRaw = String(current).toLowerCase();
        const isWaitlistPayment = currentPaymentRaw.includes("waitlist");
        const previousStatus = reg.status;
        const nextStatus = isWaitlistPayment ? "CONFIRMED" : undefined;

        setLoadingPayment(prev => ({ ...prev, [reg.id]: true }));
        setRegistrations(prev =>
            prev.map(r =>
                r.id === reg.id
                    ? {
                        ...r,
                        status: nextStatus ?? r.status,
                        customDetails: { ...r.customDetails, paymentStatus: next },
                    }
                    : r
            )
        );

        try {
            const token = await user?.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${reg.id}`,
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json",
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: JSON.stringify({ paymentStatus: next, ...(nextStatus ? { status: nextStatus } : {}) }),
                }
            );
            if (!res.ok) throw new Error("Failed");
        } catch {
            // Revert
            setRegistrations(prev =>
                prev.map(r =>
                    r.id === reg.id
                        ? {
                            ...r,
                            status: nextStatus ? previousStatus : r.status,
                            customDetails: { ...r.customDetails, paymentStatus: current },
                        }
                        : r
                )
            );
        } finally {
            setLoadingPayment(prev => ({ ...prev, [reg.id]: false }));
        }
    };

    const updateCustomStatus = async (
        reg: Registration,
        nextStatus: "CONFIRMED" | "WAITLISTED" | "CANCELLED",
        e?: React.MouseEvent
    ) => {
        e?.stopPropagation();
        if (!reg.customDetails) return;
        const prevStatus = reg.status;

        setLoadingStatus((p) => ({ ...p, [reg.id]: true }));
        setRegistrations((prev) =>
            prev.map((r) => (r.id === reg.id ? { ...r, status: nextStatus } : r))
        );

        try {
            const token = await user?.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${reg.id}`,
                {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json",
                        ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    },
                    body: JSON.stringify({ status: nextStatus }),
                }
            );
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || "Failed to update status");
            }
        } catch (err) {
            console.error(err);
            setRegistrations((prev) =>
                prev.map((r) => (r.id === reg.id ? { ...r, status: prevStatus } : r))
            );
        } finally {
            setLoadingStatus((p) => ({ ...p, [reg.id]: false }));
        }
    };

    const selectedEvent = events.find(e => e.id === selectedEventId);
    const sportId = selectedEvent?.sportId || "";
    const selectedFormId =
        typeof selectedEvent?.registrationFormId === "string"
            ? selectedEvent.registrationFormId.trim()
            : "";
    const selectedHasForm = Boolean(selectedFormId);

    // Load form field labels/order for CSV export
    useEffect(() => {
        async function fetchForm() {
            if (!selectedFormId || !user) {
                setFormFields(undefined);
                setFormSections(undefined);
                return;
            }
            try {
                const token = await user.getIdToken();
                const res = await fetch(`/api/admin/registration-forms/${selectedFormId}`, {
                    headers: { Authorization: `Bearer ${token}` },
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data?.error ?? "Failed to load form");
                const form = data.form ?? data;
                setFormFields(Array.isArray(form?.fields) ? form.fields : undefined);
                setFormSections(Array.isArray(form?.sections) ? form.sections : undefined);
            } catch (err) {
                console.error(err);
                setFormFields(undefined);
                setFormSections(undefined);
            }
        }
        void fetchForm();
    }, [user, selectedFormId]);
    const isCustomForm = (reg: Registration) => !!reg.customDetails;
    const isArchived = (reg: Registration) => !!reg.customDetails?.archivedAt;

    const sendPaymentLink = async (reg: Registration, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!user || !selectedEventId) return;
        setLoadingReminder((p) => ({ ...p, [reg.id]: true }));
        setReminderMsg((p) => ({ ...p, [reg.id]: "" }));
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/admin/send-reminder", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ eventId: selectedEventId, registrationId: reg.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error ?? "Failed to send payment link");
            setReminderMsg((p) => ({
                ...p,
                [reg.id]: data.sentTo ? `Sent to ${data.sentTo}` : "Sent",
            }));
        } catch (err) {
            setReminderMsg((p) => ({
                ...p,
                [reg.id]: err instanceof Error ? err.message : "Failed to send",
            }));
        } finally {
            setLoadingReminder((p) => ({ ...p, [reg.id]: false }));
        }
    };

    const promoteSendPaymentLink = async (reg: Registration, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!user || !selectedEventId) return;
        setLoadingPromote((p) => ({ ...p, [reg.id]: true }));
        setReminderMsg((p) => ({ ...p, [reg.id]: "" }));
        try {
            const token = await user.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${reg.id}/promote-pay-link`,
                {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}` },
                }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error ?? "Failed to promote");
            setRegistrations((prev) =>
                prev.map((r) =>
                    r.id === reg.id
                        ? {
                              ...r,
                              status: "PENDING_PAYMENT",
                              customDetails: {
                                  ...(r.customDetails || {}),
                                  paymentStatus: "pending_payment",
                                  isDraft: false,
                              },
                          }
                        : r
                )
            );
            setReminderMsg((p) => ({
                ...p,
                [reg.id]: data.sentTo
                    ? `Promoted — payment link sent to ${data.sentTo}`
                    : "Promoted to payment pending",
            }));
        } catch (err) {
            setReminderMsg((p) => ({
                ...p,
                [reg.id]: err instanceof Error ? err.message : "Failed to promote",
            }));
        } finally {
            setLoadingPromote((p) => ({ ...p, [reg.id]: false }));
        }
    };

    const cancelPromotion = async (reg: Registration, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!user || !selectedEventId) return;
        setLoadingCancelPromo((p) => ({ ...p, [reg.id]: true }));
        setReminderMsg((p) => ({ ...p, [reg.id]: "" }));
        try {
            const token = await user.getIdToken();
            const res = await fetch(
                `/api/admin/events/${selectedEventId}/registrations/${reg.id}/cancel-promotion`,
                {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}` },
                }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error ?? "Failed to cancel promotion");
            setRegistrations((prev) =>
                prev.map((r) =>
                    r.id === reg.id
                        ? {
                              ...r,
                              status: "WAITLISTED",
                              customDetails: {
                                  ...(r.customDetails || {}),
                                  paymentStatus: "waitlisted_no_payment",
                              },
                          }
                        : r
                )
            );
            setReminderMsg((p) => ({ ...p, [reg.id]: "Promotion cancelled — back on waitlist" }));
        } catch (err) {
            setReminderMsg((p) => ({
                ...p,
                [reg.id]: err instanceof Error ? err.message : "Failed to cancel",
            }));
        } finally {
            setLoadingCancelPromo((p) => ({ ...p, [reg.id]: false }));
        }
    };
    const activeRegistrations = registrations.filter((r) => !isArchived(r));
    const archivedRegistrations = registrations.filter((r) => isArchived(r));

    const regStatusFields = (reg: Registration) => ({
        status: reg.status,
        paymentStatus: reg.customDetails?.paymentStatus,
    });

    const stats = {
        total: activeRegistrations.length,
        confirmed: activeRegistrations.filter((r) => registrationIsConfirmed(regStatusFields(r))).length,
        waitlisted: activeRegistrations.filter((r) => registrationIsWaitlisted(regStatusFields(r))).length,
        pendingPayment: activeRegistrations.filter(
            (r) =>
                r.customDetails &&
                !registrationIsWaitlisted(regStatusFields(r)) &&
                !["paid"].includes(r.customDetails.paymentStatus || "pending")
        ).length,
    };

    const getSkillLevel = (skillLevels?: Record<string, string>) => {
        if (!skillLevels) return "-";
        const match = Object.entries(skillLevels).find(
            ([k]) => k.toLowerCase() === sportId.toLowerCase()
        );
        return match ? String(match[1]) : "-";
    };

    if (loadingEvents) {
        return (
            <div className="flex items-center justify-center h-64">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
        );
    }

    return (
        <div className="space-y-6 max-w-7xl mx-auto">
            {/* Header */}
            <div>
                <h1 className="text-3xl font-bold tracking-tight">Manage Registrations</h1>
                <p className="text-muted-foreground mt-1">
                    View and manage form registrations for active featured events and tournaments.
                </p>
            </div>

            {/* Event Selector */}
            <Card>
                <CardContent className="pt-6">
                    <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
                        <div className="flex-1 max-w-sm">
                            <label className="text-sm font-medium mb-1.5 block">Select Event</label>
                            <Select value={selectedEventId} onValueChange={setSelectedEventId}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Choose an event..." />
                                </SelectTrigger>
                                <SelectContent>
                                    {events.length === 0 ? (
                                        <SelectItem value="__none" disabled>
                                            No active featured events
                                        </SelectItem>
                                    ) : (
                                        events.map((e) => (
                                            <SelectItem key={e.id} value={e.id}>
                                                {e.title}
                                            </SelectItem>
                                        ))
                                    )}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="mt-5 sm:mt-0 self-end flex flex-wrap gap-2">
                            {selectedEventId && selectedHasForm ? (
                                <Button variant="default" size="sm" asChild>
                                    <Link href={`/admin/events/${selectedEventId}/register-on-behalf`}>
                                        Register on behalf
                                    </Link>
                                </Button>
                            ) : null}
                            <RegistrationCsvExportButton
                                variant="outline"
                                size="sm"
                                eventTitle={selectedEvent?.title || "event"}
                                registrations={registrations
                                    .filter((r) => !!r.customDetails)
                                    .map((r) => ({
                                        id: r.id,
                                        status: r.status,
                                        createdAt: r.createdAt ?? null,
                                        customDetails: r.customDetails ?? null,
                                    }))}
                                formFields={formFields}
                                formSections={formSections}
                                disabled={loadingRegs || !selectedEventId}
                            />
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setRegsRefreshKey((k) => k + 1)}
                                disabled={loadingRegs}
                            >
                                <RefreshCw className={`h-4 w-4 mr-2 ${loadingRegs ? "animate-spin" : ""}`} />
                                Refresh
                            </Button>
                        </div>
                    </div>
                    {selectedEventId && selectedHasForm ? (
                        <RegistrationInviteControls
                            key={selectedEventId}
                            eventId={selectedEventId}
                            className="mt-4"
                        />
                    ) : null}
                </CardContent>
            </Card>

            {/* Stats */}
            {selectedEventId && !loadingRegs && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <Card>
                        <CardContent className="pt-6 flex items-center gap-3">
                            <Users className="h-5 w-5 text-muted-foreground" />
                            <div>
                                <p className="text-2xl font-bold">{stats.total}</p>
                                <p className="text-xs text-muted-foreground">Total</p>
                            </div>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardContent className="pt-6 flex items-center gap-3">
                            <CheckCircle2 className="h-5 w-5 text-green-500" />
                            <div>
                                <p className="text-2xl font-bold">{stats.confirmed}</p>
                                <p className="text-xs text-muted-foreground">Confirmed</p>
                            </div>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardContent className="pt-6 flex items-center gap-3">
                            <Hourglass className="h-5 w-5 text-amber-500" />
                            <div>
                                <p className="text-2xl font-bold">{stats.waitlisted}</p>
                                <p className="text-xs text-muted-foreground">Waitlisted</p>
                            </div>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardContent className="pt-6 flex items-center gap-3">
                            <Clock className="h-5 w-5 text-yellow-500" />
                            <div>
                                <p className="text-2xl font-bold">{stats.pendingPayment}</p>
                                <p className="text-xs text-muted-foreground">Pending Payment</p>
                            </div>
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* Registrations Table */}
            <Card>
                <CardHeader>
                    <CardTitle>{selectedEvent?.title || "Select an event"}</CardTitle>
                    <CardDescription>
                        {selectedEvent
                            ? `${activeRegistrations.length} registration${activeRegistrations.length !== 1 ? "s" : ""}`
                            : "Choose an event above to view its registrations."}
                    </CardDescription>
                </CardHeader>
                <CardContent className="p-0">
                    <div className="rounded-b-lg overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-[40px]" />
                                    <TableHead>Date</TableHead>
                                    <TableHead>Participant</TableHead>
                                    <TableHead>Type</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead>Payment</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loadingRegs ? (
                                    <TableRow>
                                        <TableCell colSpan={6} className="h-32 text-center">
                                            <Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" />
                                        </TableCell>
                                    </TableRow>
                                ) : registrations.length === 0 ? (
                                    <TableRow>
                                        <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                                            {selectedEventId
                                                ? "No registrations for this event yet."
                                                : "Select an event to view registrations."}
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    activeRegistrations.map(reg => {
                                        const isCustom = isCustomForm(reg);
                                        const paymentStatus: PaymentStatus =
                                            reg.customDetails?.paymentStatus || "pending";
                                        const isPaid = paymentStatus === "paid";
                                        const isPartial = paymentStatus === "partial";
                                        const isWaitlistPayment =
                                            paymentStatus === "waitlisted_no_payment" || reg.status === "WAITLISTED";
                                        const isPendingPayment =
                                            !isPaid &&
                                            !isPartial &&
                                            !isWaitlistPayment &&
                                            (paymentStatus === "pending_payment" ||
                                                paymentStatus === "pending" ||
                                                reg.status === "PENDING_PAYMENT");
                                        const installmentsPaid: number = reg.customDetails?.installmentsPaid ?? 0;
                                        const totalInstallments: number = reg.customDetails?.totalInstallments ?? 3;
                                        const isInstallment = reg.customDetails?.paymentType === "installment";
                                        const isPaymentLoading = loadingPayment[reg.id];
                                        const isReminderLoading = !!loadingReminder[reg.id];
                                        const isPromoteLoading = !!loadingPromote[reg.id];
                                        const isCancelPromoLoading = !!loadingCancelPromo[reg.id];
                                        const firstName = reg.user?.firstName || reg.customDetails?.firstName || "";
                                        const lastName = reg.user?.lastName || reg.customDetails?.lastName || "";
                                        const email = reg.user?.email || reg.customDetails?.email || "";
                                        const photoURL = reg.user?.photoURL || reg.customDetails?.playerPhotoUrl || "";

                                        return (
                                            <Fragment key={reg.id}>
                                                <TableRow
                                                    className="cursor-pointer hover:bg-muted/50"
                                                    onClick={() => toggleRow(reg.id)}
                                                >
                                                    <TableCell>
                                                        {expandedRows[reg.id]
                                                            ? <ChevronDown className="h-4 w-4 text-muted-foreground" />
                                                            : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                                                    </TableCell>
                                                    <TableCell className="whitespace-nowrap text-sm">
                                                        {reg.createdAt
                                                            ? new Date(reg.createdAt).toLocaleString("en-US", {
                                                                  month: "short", day: "numeric",
                                                                  year: "numeric", hour: "numeric", minute: "2-digit",
                                                              })
                                                            : "N/A"}
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex items-center gap-3">
                                                            <Avatar className="h-8 w-8">
                                                                <AvatarImage src={photoURL} />
                                                                <AvatarFallback>
                                                                    {firstName?.[0]}{lastName?.[0]}
                                                                </AvatarFallback>
                                                            </Avatar>
                                                            <div>
                                                                <p className="font-medium text-sm">{firstName} {lastName}</p>
                                                                <p className="text-xs text-muted-foreground">{email}</p>
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="outline" className="text-xs">
                                                            {isCustom ? "Form" : "RSVP"}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge
                                                            variant={reg.status === "CONFIRMED" ? "default" : "secondary"}
                                                            className="text-xs"
                                                        >
                                                            {reg.status}
                                                            {reg.waitlistPosition ? ` #${reg.waitlistPosition}` : ""}
                                                        </Badge>
                                                    </TableCell>
                                                    <TableCell>
                                                        {isCustom ? (
                                                            <div className="flex flex-wrap items-center gap-2 cursor-default" onClick={e => e.stopPropagation()}>
                                                                <span className={`inline-flex cursor-default select-none items-center rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset ${
                                                                    isPaid
                                                                        ? "bg-green-50 text-green-700 ring-green-600/20 dark:bg-green-900/20 dark:text-green-400"
                                                                        : isPartial
                                                                        ? "bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-900/20 dark:text-blue-400"
                                                                        : isWaitlistPayment
                                                                        ? "bg-yellow-50 text-yellow-800 ring-yellow-600/20 dark:bg-yellow-900/20 dark:text-yellow-300"
                                                                        : "bg-yellow-50 text-yellow-800 ring-yellow-600/20 dark:bg-yellow-900/20 dark:text-yellow-400"
                                                                }`}>
                                                                    {isPaid
                                                                        ? isInstallment ? `Paid (3/3)` : "Paid"
                                                                        : isPartial
                                                                        ? `Partial (${installmentsPaid}/${totalInstallments})`
                                                                        : isWaitlistPayment
                                                                        ? "Waitlist (No payment)"
                                                                        : isPendingPayment
                                                                        ? "Payment pending"
                                                                        : "Pending"}
                                                                </span>
                                                                {isWaitlistPayment ? (
                                                                    <>
                                                                        <Button
                                                                            variant="outline"
                                                                            size="sm"
                                                                            className="h-6 px-2 text-xs gap-1"
                                                                            onClick={(e) =>
                                                                                void promoteSendPaymentLink(reg, e)
                                                                            }
                                                                            disabled={isPromoteLoading}
                                                                        >
                                                                            {isPromoteLoading ? (
                                                                                <Loader2 className="h-3 w-3 animate-spin" />
                                                                            ) : (
                                                                                <Mail className="h-3 w-3" />
                                                                            )}
                                                                            Promote - Send Payment Link
                                                                        </Button>
                                                                        <Button
                                                                            variant="outline"
                                                                            size="sm"
                                                                            className="h-6 px-2 text-xs"
                                                                            onClick={(e) => togglePayment(reg, e)}
                                                                            disabled={isPaymentLoading}
                                                                        >
                                                                            {isPaymentLoading ? (
                                                                                <Loader2 className="h-3 w-3 animate-spin" />
                                                                            ) : (
                                                                                "Promote - Mark Paid"
                                                                            )}
                                                                        </Button>
                                                                    </>
                                                                ) : null}
                                                                {isPendingPayment ? (
                                                                    <>
                                                                        <Button
                                                                            variant="outline"
                                                                            size="sm"
                                                                            className="h-6 px-2 text-xs gap-1"
                                                                            onClick={(e) => void sendPaymentLink(reg, e)}
                                                                            disabled={isReminderLoading}
                                                                        >
                                                                            {isReminderLoading ? (
                                                                                <Loader2 className="h-3 w-3 animate-spin" />
                                                                            ) : (
                                                                                <Mail className="h-3 w-3" />
                                                                            )}
                                                                            Send payment link
                                                                        </Button>
                                                                        <Button
                                                                            variant="outline"
                                                                            size="sm"
                                                                            className="h-6 px-2 text-xs"
                                                                            onClick={(e) => void cancelPromotion(reg, e)}
                                                                            disabled={isCancelPromoLoading}
                                                                        >
                                                                            {isCancelPromoLoading ? (
                                                                                <Loader2 className="h-3 w-3 animate-spin" />
                                                                            ) : (
                                                                                "Cancel promotion"
                                                                            )}
                                                                        </Button>
                                                                    </>
                                                                ) : null}
                                                                {reminderMsg[reg.id] ? (
                                                                    <span className="text-[11px] text-muted-foreground">
                                                                        {reminderMsg[reg.id]}
                                                                    </span>
                                                                ) : null}
                                                                {!isWaitlistPayment ? (
                                                                    <Button
                                                                        variant="outline"
                                                                        size="sm"
                                                                        className="h-6 px-2 text-xs"
                                                                        onClick={(e) => togglePayment(reg, e)}
                                                                        disabled={isPaymentLoading}
                                                                    >
                                                                        {isPaymentLoading ? (
                                                                            <Loader2 className="h-3 w-3 animate-spin" />
                                                                        ) : isPaid ? (
                                                                            "Mark Pending"
                                                                        ) : (
                                                                            "Mark Paid"
                                                                        )}
                                                                    </Button>
                                                                ) : null}
                                                            </div>
                                                        ) : (
                                                            <span className="text-xs text-muted-foreground">Token-based</span>
                                                        )}
                                                    </TableCell>
                                                </TableRow>

                                                {/* Expanded Detail Row */}
                                                {expandedRows[reg.id] && (
                                                    <TableRow className="bg-muted/10 hover:bg-muted/10">
                                                        <TableCell colSpan={6} className="p-0 border-b">
                                                            {isCustom ? (
                                                                <CustomFormDetails
                                                                    reg={reg}
                                                                    onEdit={openEdit}
                                                                    onDelete={openDelete}
                                                                    onArchive={toggleArchive}
                                                                    archiving={!!archiving[reg.id]}
                                                                    onStatusChange={(r, next) => updateCustomStatus(r, next)}
                                                                    statusLoading={!!loadingStatus[reg.id]}
                                                                    onSendPaymentLink={
                                                                        isPendingPayment
                                                                            ? (r) => void sendPaymentLink(r)
                                                                            : undefined
                                                                    }
                                                                    reminderLoading={isReminderLoading}
                                                                    reminderMsg={reminderMsg[reg.id]}
                                                                />
                                                            ) : (
                                                                <RSVPDetails reg={reg} sportId={sportId} getSkillLevel={getSkillLevel} />
                                                            )}
                                                        </TableCell>
                                                    </TableRow>
                                                )}
                                            </Fragment>
                                        );
                                    })
                                )}
                            </TableBody>
                        </Table>
                    </div>
                </CardContent>
            </Card>

            {/* Archived registrations (custom form) */}
            {selectedEventId && !loadingRegs && archivedRegistrations.length > 0 && (
                <Card>
                    <CardHeader>
                        <CardTitle>Archived registrations</CardTitle>
                        <CardDescription>
                            Archived players are hidden from the public event page and from the active list above.
                            You can unarchive them to restore them.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="p-0">
                        <div className="rounded-b-lg overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Date</TableHead>
                                        <TableHead>Participant</TableHead>
                                        <TableHead>Status</TableHead>
                                        <TableHead className="text-right">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {archivedRegistrations.map((reg) => {
                                        const d = reg.customDetails || {};
                                        const firstName = reg.user?.firstName || d.firstName || "";
                                        const lastName = reg.user?.lastName || d.lastName || "";
                                        const email = reg.user?.email || d.email || "";
                                        const archivedAt = d.archivedAt;
                                        const archivedAtStr =
                                            typeof archivedAt === "string"
                                                ? archivedAt
                                                : archivedAt && typeof archivedAt === "object"
                                                  ? JSON.stringify(archivedAt)
                                                  : "";
                                        const isArchiving = !!archiving[reg.id];
                                        return (
                                            <TableRow key={reg.id}>
                                                <TableCell className="whitespace-nowrap text-sm">
                                                    {archivedAtStr ? (
                                                        new Date(archivedAtStr).toLocaleString("en-US", {
                                                            month: "short",
                                                            day: "numeric",
                                                            year: "numeric",
                                                            hour: "numeric",
                                                            minute: "2-digit",
                                                        })
                                                    ) : (
                                                        "—"
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    <div>
                                                        <p className="font-medium text-sm">{firstName} {lastName}</p>
                                                        <p className="text-xs text-muted-foreground">{email}</p>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    <Badge variant="secondary" className="text-xs">
                                                        {reg.status}
                                                    </Badge>
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <Button
                                                        variant="secondary"
                                                        size="sm"
                                                        className="gap-2"
                                                        onClick={(e) => toggleArchive(reg, e)}
                                                        disabled={isArchiving}
                                                    >
                                                        {isArchiving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                                        Unarchive
                                                    </Button>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    </CardContent>
                </Card>
            )}

            <Dialog open={editOpen} onOpenChange={setEditOpen}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>Edit Registration</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-2">
                        <p className="text-sm text-muted-foreground">
                            Edit the JSON and save. Only allowed fields will be updated.
                        </p>
                        <Textarea
                            value={editJson}
                            onChange={(e) => setEditJson(e.target.value)}
                            className="min-h-[320px] font-mono text-xs"
                        />
                        {editError && <p className="text-sm text-destructive">{editError}</p>}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditOpen(false)} disabled={savingEdit}>
                            Cancel
                        </Button>
                        <Button onClick={saveEdit} disabled={savingEdit}>
                            {savingEdit ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Changes"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>Delete registration?</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-2">
                        <p className="text-sm text-muted-foreground">
                            This will permanently delete the registration record. This action cannot be undone.
                        </p>
                        {deleteError && <p className="text-sm text-destructive">{deleteError}</p>}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={deleting}>
                            Cancel
                        </Button>
                        <Button variant="destructive" onClick={confirmDelete} disabled={deleting}>
                            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

// ── Expanded detail panels ─────────────────────────────────────────────────

function CustomFormDetails({
    reg,
    onEdit,
    onDelete,
    onArchive,
    archiving,
    onStatusChange,
    statusLoading,
    onSendPaymentLink,
    reminderLoading,
    reminderMsg,
}: {
    reg: Registration;
    onEdit: (reg: Registration, e: React.MouseEvent) => void;
    onDelete: (reg: Registration, e: React.MouseEvent) => void;
    onArchive: (reg: Registration, e: React.MouseEvent) => void;
    archiving: boolean;
    onStatusChange: (reg: Registration, nextStatus: "CONFIRMED" | "WAITLISTED" | "CANCELLED") => void;
    statusLoading: boolean;
    onSendPaymentLink?: (reg: Registration) => void;
    reminderLoading?: boolean;
    reminderMsg?: string;
}) {
    const d = reg.customDetails || {};
    const isArchived = !!(d as any).archivedAt;

    // Build a flat list of fields, filtering out system/signature fields and empty values
    const skip = new Set(["registeredAt", "paymentStatus"]);
    // Matches volleyball (agreementSignature) and dynamic forms (participationAgreementSignature, …)
    const isSignatureKey = (k: string) => /signature/i.test(k);
    const isEmptyValue = (v: unknown) => {
        if (v === undefined || v === null) return true;
        if (typeof v === "string") return v.trim().length === 0;
        if (Array.isArray(v)) return v.length === 0;
        if (typeof v === "object") return Object.keys(v as Record<string, unknown>).length === 0;
        return false;
    };

    const fields = Object.entries(d).filter(
        ([k, v]) => !skip.has(k) && !isSignatureKey(k) && !isEmptyValue(v)
    );

    const signatureKeys = Object.keys(d).filter(isSignatureKey).sort();

    // Group the known volleyball fields, fallback to raw key/value dump for other event types
    const knownGroups = [
        {
            title: "Personal Info",
            keys: ["firstName", "lastName", "email", "whatsappNumber", "its", "dateOfBirth", "age", "jamaatAffiliation"],
        },
        {
            title: "Physical & Skills",
            keys: ["tshirtSize", "heightFeet", "heightInches", "weight", "strongestPosition", "playFrequency", "isCaptain"],
        },
        {
            title: "Emergency Contact",
            keys: ["iceFirstName", "iceLastName", "icePhone", "foodAllergies", "injuries"],
        },
        {
            title: "Draft Pitch",
            keys: ["draftPitch"],
        },
    ];

    const knownKeys = new Set(knownGroups.flatMap(g => g.keys));
    const unknownFields = fields.filter(([k]) => !knownKeys.has(k));

    const label = (k: string) =>
        k.replace(/([A-Z])/g, " $1").replace(/^./, s => s.toUpperCase());

    const formatFirestoreTimestamp = (v: unknown): string | null => {
        if (!v || typeof v !== "object") return null;
        const obj = v as Record<string, unknown>;
        const secRaw = obj._seconds ?? obj.seconds;
        const nsRaw = obj._nanoseconds ?? obj.nanoseconds;
        if (typeof secRaw !== "number") return null;
        const ms = secRaw * 1000 + (typeof nsRaw === "number" ? Math.floor(nsRaw / 1_000_000) : 0);
        const dt = new Date(ms);
        if (Number.isNaN(dt.getTime())) return null;
        return dt.toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
        });
    };

    const renderValue = (k: string, v: unknown) => {
        if (k === "skills" && v && typeof v === "object" && !Array.isArray(v)) {
            const entries = Object.entries(v as Record<string, unknown>);
            return (
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                    {entries.map(([sk, sv]) => (
                        <span key={sk} className="whitespace-nowrap">
                            <span className="font-medium text-foreground">{label(sk)}:</span>{" "}
                            {String(sv)}
                        </span>
                    ))}
                </div>
            );
        }

        if (Array.isArray(v)) return v.join(", ");
        if (typeof v === "object") {
            const timestamp = formatFirestoreTimestamp(v);
            if (timestamp) return timestamp;
            return JSON.stringify(v, null, 0);
        }
        if (typeof v === "boolean") return v ? "Yes" : "No";
        return String(v);
    };

    return (
        <div className="p-6 space-y-4">
            <div className="flex flex-wrap justify-end gap-2">
                {onSendPaymentLink ? (
                    <Button
                        variant="outline"
                        size="sm"
                        className="gap-2"
                        onClick={() => onSendPaymentLink(reg)}
                        disabled={reminderLoading}
                    >
                        {reminderLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                        Send payment link
                    </Button>
                ) : null}
                <Button
                    variant="secondary"
                    size="sm"
                    className="gap-2"
                    onClick={(e) => onArchive(reg, e)}
                    disabled={archiving}
                >
                    {archiving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {isArchived ? "Unarchive" : "Archive"}
                </Button>
                <Button variant="outline" size="sm" className="gap-2" onClick={(e) => onEdit(reg, e)}>
                    <Pencil className="h-4 w-4" />
                    Edit Registration
                </Button>
                <Button variant="destructive" size="sm" className="gap-2" onClick={(e) => onDelete(reg, e)}>
                    <Trash2 className="h-4 w-4" />
                    Delete
                </Button>
            </div>
            {reminderMsg ? <p className="text-right text-xs text-muted-foreground">{reminderMsg}</p> : null}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 text-sm">
            {knownGroups.map(group => {
                const groupFields = group.keys
                    .map(k => [k, d[k]])
                    .filter(([, v]) => !isEmptyValue(v));
                if (groupFields.length === 0) return null;
                return (
                    <div key={group.title} className="space-y-1.5">
                        <h4 className="font-semibold text-foreground border-b pb-1 mb-2">{group.title}</h4>
                        {groupFields.map(([k, v]) => (
                            <div key={String(k)} className="break-words">
                                <span className="text-muted-foreground">{label(String(k))}: </span>
                                <span className="break-words whitespace-pre-wrap align-top">
                                    {renderValue(String(k), v)}
                                </span>
                            </div>
                        ))}
                    </div>
                );
            })}

            {/* Unknown / extra fields for non-volleyball events */}
            {unknownFields.length > 0 && (
                <div className="space-y-1.5">
                    <h4 className="font-semibold text-foreground border-b pb-1 mb-2">Additional Info</h4>
                    {unknownFields.map(([k, v]) => (
                        <div key={String(k)} className="break-words">
                            <span className="text-muted-foreground">{label(String(k))}: </span>
                            <span className="break-words whitespace-pre-wrap align-top">
                                {renderValue(String(k), v)}
                            </span>
                        </div>
                    ))}
                </div>
            )}

            {/* Registration status */}
            <div className="space-y-1.5">
                <h4 className="font-semibold text-foreground border-b pb-1 mb-2">Registration Status</h4>
                <Select
                    value={reg.status || "CONFIRMED"}
                    onValueChange={(v) => onStatusChange(reg, v as any)}
                    disabled={statusLoading}
                >
                    <SelectTrigger className="w-[220px]">
                        <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="CONFIRMED">CONFIRMED</SelectItem>
                        <SelectItem value="WAITLISTED">WAITLISTED</SelectItem>
                        <SelectItem value="CANCELLED">CANCELLED</SelectItem>
                    </SelectContent>
                </Select>
            </div>

            {signatureKeys.length > 0 && (
            <div className="space-y-1.5">
                <h4 className="font-semibold text-foreground border-b pb-1 mb-2">Signatures</h4>
                {signatureKeys.map(sigKey => (
                    <p key={sigKey}>
                        <span className="text-muted-foreground">{label(sigKey)}: </span>
                        {d[sigKey] && d[sigKey] !== "data:," ? (
                            <span className="text-green-600 font-medium">Signed</span>
                        ) : (
                            <span className="text-destructive font-medium">Missing</span>
                        )}
                    </p>
                ))}
            </div>
            )}
            </div>
        </div>
    );
}

function RSVPDetails({
    reg,
    sportId,
    getSkillLevel,
}: {
    reg: Registration;
    sportId: string;
    getSkillLevel: (s?: Record<string, string>) => string;
}) {
    return (
        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
            <div className="space-y-1.5">
                <h4 className="font-semibold text-foreground border-b pb-1 mb-2">RSVP Details</h4>
                <p><span className="text-muted-foreground">Status: </span>{reg.status}</p>
                <p><span className="text-muted-foreground">Waitlist Position: </span>{reg.waitlistPosition ?? "—"}</p>
                <p><span className="text-muted-foreground">Attended: </span>{reg.attended ? "Yes" : "No"}</p>
            </div>
            <div className="space-y-1.5">
                <h4 className="font-semibold text-foreground border-b pb-1 mb-2">Skill Level</h4>
                <p>
                    <span className="text-muted-foreground">{sportId || "Sport"}: </span>
                    {getSkillLevel(reg.user?.skillLevels)}
                </p>
            </div>
        </div>
    );
}
