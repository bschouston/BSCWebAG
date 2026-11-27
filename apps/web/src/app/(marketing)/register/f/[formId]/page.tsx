import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getAdminDb } from "@/lib/firebase/admin";
import { getFieldTypeCatalog } from "@/lib/registration-forms/field-types-server";
import { getRegistrationForm } from "@/lib/registration-forms/server";
import { DynamicRegistrationForm } from "@/components/forms/dynamic-registration-form";
import { eventHasRegistrationFees, registrationFeeAmount } from "@/lib/registration-fee";
import { registrationInviteIsValid } from "@/lib/registration-invite";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ formId: string }>;
  searchParams: Promise<{ eventId?: string; edit?: string; invite?: string }>;
}

export default async function DynamicRegisterPage({ params, searchParams }: Props) {
  const { formId } = await params;
  const { eventId, invite } = await searchParams;

  const [form, catalog] = await Promise.all([getRegistrationForm(formId), getFieldTypeCatalog()]);
  if (!form || form.status !== "ACTIVE") notFound();

  let registrationFee: number | undefined;
  let eventHasFees = false;
  let eventTitle: string | undefined;
  let registrationEndIso: string | undefined;
  let registrationsClosedAtIso: string | undefined;
  let registrationDeadline: string | undefined;
  let inviteBypass = false;
  let inviteToken: string | undefined;

  if (eventId) {
    try {
      const snap = await getAdminDb().collection("events").doc(eventId).get();
      if (snap.exists) {
        const data = snap.data()!;
        eventHasFees = eventHasRegistrationFees(data.registrationFees);
        const fee = registrationFeeAmount(data.registrationFees);
        if (fee != null) registrationFee = fee;
        if (data.title) eventTitle = String(data.title);
        if (data.registrationEnd?.toDate) {
          registrationEndIso = data.registrationEnd.toDate().toISOString();
        }
        if ((data as any).registrationsClosedAt?.toDate) {
          registrationsClosedAtIso = (data as any).registrationsClosedAt.toDate().toISOString();
        }
        if ((data as any).registrationDeadline) {
          registrationDeadline = String((data as any).registrationDeadline);
        }
        if (registrationInviteIsValid(data, invite)) {
          inviteBypass = true;
          inviteToken = String(invite).trim();
        }
      }
    } catch {
      // non-critical
    }
  }

  return (
    <div className="min-h-screen bg-muted/20 py-12 px-4 md:px-0">
      <div className="max-w-4xl mx-auto space-y-6">
        <Suspense fallback={<div className="text-center p-8">Loading form...</div>}>
          <DynamicRegistrationForm
            formDef={{
              id: form.id,
              name: form.name,
              description: form.description,
              sections: form.sections,
              fields: form.fields,
            }}
            registrationFee={registrationFee}
            eventHasFees={eventHasFees}
            eventTitle={eventTitle}
            registrationEndIso={registrationEndIso}
            registrationsClosedAtIso={registrationsClosedAtIso}
            registrationDeadline={registrationDeadline}
            inviteBypass={inviteBypass}
            inviteToken={inviteToken}
            fieldTypes={catalog.types}
          />
        </Suspense>
      </div>
    </div>
  );
}
