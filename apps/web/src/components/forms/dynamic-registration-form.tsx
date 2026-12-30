"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useSearchParams } from "next/navigation";
import SignatureCanvas from "react-signature-canvas";
import { useTheme } from "next-themes";
import { Loader2, Upload, X } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { storage } from "@/lib/firebase/client";
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";
import {
  REGISTRATION_PHOTO_ACCEPT,
  registrationPhotoError,
  registrationPhotoPath,
  registrationPhotoType,
} from "@/lib/registration-photo";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  RegistrationFormField,
  RegistrationFormSection,
} from "@/lib/registration-forms/types";
import { sanitizeSectionHtml, sectionBodyIsHtml } from "@/lib/registration-forms/section-html";
import { sectionTintStyle } from "@/lib/registration-forms/section-color";
import { publicSiteUrl } from "@/lib/site-url";
import {
  DEFAULT_FIELD_TYPES,
  fieldBehavior,
  fieldDescriptionText,
  fieldExample,
  fieldSublabel,
  type FieldTypeDefinition,
} from "@/lib/registration-forms/field-types";
import type { RegistrationFieldType } from "@/lib/registration-forms/types";

type FieldKind = (field: RegistrationFormField) => RegistrationFieldType;

function signatureAgreementText(field: RegistrationFormField): string {
  return typeof field.agreementText === "string" ? field.agreementText.trim() : "";
}

const pairLabelClass = "w-full min-w-0 md:self-end";
const pairControlClass = "min-w-0 self-start space-y-2 md:mt-2 md:pb-6";

function fieldLabelContent(
  field: RegistrationFormField,
  options?: { label?: string; requiredMark?: boolean }
) {
  const text = fieldDescriptionText(field);
  const label = options?.label ?? field.label;
  const mark = options?.requiredMark ?? field.required;
  return (
    <span className="block w-full min-w-0 whitespace-normal leading-snug">
      {label}
      {mark ? " *" : ""}
      {text ? <span className="font-normal text-muted-foreground"> ({text})</span> : null}
    </span>
  );
}

function FormIntro({
  description,
  adminProxy,
  registrationFee,
  afterEnd,
}: {
  description?: string;
  adminProxy?: boolean;
  registrationFee?: number;
  afterEnd?: boolean;
}) {
  const text = adminProxy
    ? "Fill out the form on the participant’s behalf. They will receive a payment link by email."
    : (description?.trim() ?? "");
  const extras = [
    registrationFee != null ? `Registration fee: $${registrationFee}.` : "",
    afterEnd ? "Waitlist mode." : "",
  ].filter(Boolean);
  if (!text && extras.length === 0) return null;
  return (
    <p className="whitespace-pre-line text-muted-foreground">
      {text}
      {text && extras.length ? " " : ""}
      {extras.join(" ")}
    </p>
  );
}

function SectionBody({ body }: { body: string }) {
  if (sectionBodyIsHtml(body)) {
    return (
      <div
        className="text-sm leading-relaxed text-muted-foreground [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-foreground/30 [&_blockquote]:pl-3 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:text-foreground [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-foreground [&_hr]:my-3 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_p:last-child]:mb-0 [&_strong]:font-semibold [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5"
        dangerouslySetInnerHTML={{ __html: sanitizeSectionHtml(body) }}
      />
    );
  }
  const lines = body
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  return (
    <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
      {lines.map((line) => {
        const colon = line.indexOf(":");
        if (colon > 0) {
          const label = line.slice(0, colon + 1);
          const rest = line.slice(colon + 1).trim();
          return (
            <p key={line}>
              <span className="font-semibold text-foreground">{label}</span>
              {rest ? ` ${rest}` : null}
            </p>
          );
        }
        return <p key={line}>{line}</p>;
      })}
    </div>
  );
}

/** Half-width fields stay paired; known full-bleed types span the row. */
function isFullWidthField(field: RegistrationFormField, kind: FieldKind) {
  const behavior = kind(field);
  return (
    behavior === "textarea" ||
    behavior === "skillsGrid" ||
    behavior === "matrix" ||
    behavior === "photo" ||
    behavior === "signature" ||
    behavior === "checkboxGroup" ||
    behavior === "checkbox" ||
    behavior === "radio" ||
    field.id === "studentStatus" ||
    field.id === "organizedLeaguesOutside" ||
    field.id === "previousTournaments" ||
    field.id === "preferredPosition" ||
    field.id === "skillLevel"
  );
}

type FormMeta = {
  id: string;
  name: string;
  description?: string;
  sections: RegistrationFormSection[];
  fields: RegistrationFormField[];
};

const DOB_PATTERN = /^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])\/\d{4}$/;

/** Text fields that represent a date of birth entered as MM/DD/YYYY. */
function isDobTextField(field: RegistrationFormField, kind: FieldKind) {
  return (
    kind(field) === "text" &&
    (field.id === "dateOfBirth" ||
      /date of birth/i.test(field.label) ||
      /MM\/DD\/YYYY/i.test(field.description ?? ""))
  );
}

/** ITS membership number — exactly 8 digits. */
function isItsField(field: RegistrationFormField, kind: FieldKind) {
  return (
    kind(field) === "text" &&
    (field.id === "its" || /\bITS\b/i.test(field.label))
  );
}

function blankNumberToUndefined(value: unknown): unknown {
  if (value == null || value === "") return undefined;
  if (typeof value === "number" && Number.isNaN(value)) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

function numberControlValue(value: unknown): string | number {
  if (typeof value === "number" && !Number.isNaN(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return value;
  return "";
}

function boundedNumber(field: RegistrationFormField, required: boolean) {
  let num = z.coerce.number({ message: "Enter a number" });
  if (field.min != null) num = num.min(field.min);
  if (field.max != null) num = num.max(field.max);
  return z.preprocess(blankNumberToUndefined, required ? num : num.optional());
}

function buildZodSchema(fields: RegistrationFormField[], kind: FieldKind) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of fields) {
    if (!field.enabled) continue;
    let schema: z.ZodTypeAny;
    const behavior = kind(field);
    switch (behavior) {
      case "email":
        schema = z.string().trim().email("Invalid email");
        break;
      case "tel":
        schema = z
          .string()
          .trim()
          .refine((v) => {
            const digits = v.replace(/\D/g, "");
            return digits.length >= 10 && digits.length <= 15;
          }, "Enter a valid phone number, e.g. (123) 456-7890");
        break;
      case "date":
        schema = z
          .string()
          .trim()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date")
          .refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date");
        break;
      case "number":
      case "rating":
        schema = boundedNumber(field, field.required);
        break;
      case "checkbox":
        schema = z.boolean().optional();
        break;
      case "checkboxGroup":
        schema = z.array(z.string()).optional();
        break;
      case "skillsGrid": {
        const skills: Record<string, z.ZodTypeAny> = {};
        for (const s of field.skillKeys ?? []) {
          skills[s.key] = z.preprocess(
            blankNumberToUndefined,
            z.coerce.number({ message: "Enter a number" }).min(1).max(10)
          );
        }
        schema = z.object(skills);
        break;
      }
      case "matrix": {
        const rows: Record<string, z.ZodTypeAny> = {};
        for (const row of field.matrixRows ?? []) {
          rows[row.key] = field.required
            ? z.string().min(1, "Required")
            : z.string().optional();
        }
        schema = z.object(rows);
        break;
      }
      case "photo":
      case "signature":
        schema = field.required ? z.string().min(1, "Required") : z.string().optional();
        break;
      default:
        if (isDobTextField(field, kind)) {
          schema = z
            .string()
            .trim()
            .regex(DOB_PATTERN, "Enter date as MM/DD/YYYY, e.g. 03/27/2001")
            .refine((v) => {
              const [m, d, y] = v.split("/").map(Number);
              const date = new Date(y, m - 1, d);
              return (
                date.getFullYear() === y &&
                date.getMonth() === m - 1 &&
                date.getDate() === d &&
                date <= new Date()
              );
            }, "Enter a real past date as MM/DD/YYYY");
        } else if (isItsField(field, kind)) {
          schema = z.string().trim().regex(/^\d{8}$/, "ITS number must be exactly 8 digits");
        } else {
          schema = z.string();
          if (field.required) schema = (schema as z.ZodString).min(1, "Required");
          else schema = schema.optional();
        }
        break;
    }
    if (
      !field.required &&
      behavior !== "checkbox" &&
      behavior !== "checkboxGroup" &&
      behavior !== "skillsGrid" &&
      behavior !== "matrix" &&
      behavior !== "number" &&
      behavior !== "rating"
    ) {
      schema = schema.optional().or(z.literal(""));
    }
    shape[field.id] = schema;
  }
  return z.object(shape);
}

function isSignatureDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:image/");
}

export function DynamicRegistrationForm({
  formDef,
  registrationFee,
  eventHasFees = false,
  eventTitle,
  registrationEndIso,
  registrationsClosedAtIso,
  registrationDeadline,
  preview = false,
  /** Admin register-on-behalf: bypass closed window, POST admin API, no Stripe redirect */
  adminProxy = false,
  adminEventId,
  onAdminProxySuccess,
  /** Valid reusable invite: open-style registration even when closed/waitlist */
  inviteBypass = false,
  inviteToken,
  fieldTypes = DEFAULT_FIELD_TYPES,
}: {
  formDef: FormMeta;
  registrationFee?: number;
  /** True when the linked event has at least one positive fee tier. */
  eventHasFees?: boolean;
  eventTitle?: string;
  registrationEndIso?: string;
  registrationsClosedAtIso?: string;
  registrationDeadline?: string;
  /** Admin template preview — no event required, submit disabled */
  preview?: boolean;
  adminProxy?: boolean;
  adminEventId?: string;
  onAdminProxySuccess?: (result: { registrationId: string; sentTo: string | null }) => void;
  inviteBypass?: boolean;
  inviteToken?: string;
  fieldTypes?: FieldTypeDefinition[];
}) {
  const searchParams = useSearchParams();
  const eventId = preview ? null : adminProxy ? adminEventId ?? null : searchParams?.get("eventId");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [previewAck, setPreviewAck] = useState(false);
  const [adminSuccess, setAdminSuccess] = useState<string | null>(null);
  const [photoFiles, setPhotoFiles] = useState<Record<string, File | null>>({});
  const [photoPreviews, setPhotoPreviews] = useState<Record<string, string | null>>({});
  const [photoErrors, setPhotoErrors] = useState<Record<string, string | null>>({});
  const sigRefs = useRef<Record<string, SignatureCanvas | null>>({});
  const { resolvedTheme } = useTheme();
  const sigPenColor = resolvedTheme === "dark" ? "#ffffff" : "#000000";
  const sigCanvasBg = resolvedTheme === "dark" ? "#18181b" : "#ffffff";
  const { user } = useAuth();
  const catalog = fieldTypes.length ? fieldTypes : DEFAULT_FIELD_TYPES;
  const kind = useCallback(
    (field: RegistrationFormField) => fieldBehavior(catalog, field.type),
    [catalog]
  );

  const enabledFields = useMemo(
    () => [...formDef.fields].filter((f) => f.enabled).sort((a, b) => a.order - b.order),
    [formDef.fields]
  );
  const sections = useMemo(
    () => [...formDef.sections].sort((a, b) => a.order - b.order),
    [formDef.sections]
  );
  const schema = useMemo(() => buildZodSchema(enabledFields, kind), [enabledFields, kind]);

  const defaults = useMemo(() => {
    const d: Record<string, unknown> = {};
    for (const f of enabledFields) {
      const behavior = kind(f);
      if (behavior === "checkbox") d[f.id] = false;
      else if (behavior === "checkboxGroup") d[f.id] = [];
      else if (behavior === "skillsGrid") {
        const skills: Record<string, string> = {};
        for (const s of f.skillKeys ?? []) skills[s.key] = "";
        d[f.id] = skills;
      } else if (behavior === "matrix") {
        const matrix: Record<string, string> = {};
        for (const row of f.matrixRows ?? []) matrix[row.key] = "";
        d[f.id] = matrix;
      } else d[f.id] = "";
    }
    return d;
  }, [enabledFields, kind]);

  const form = useForm({
    resolver: zodResolver(schema) as any,
    defaultValues: defaults,
  });

  useEffect(() => {
    form.reset(defaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formDef.id]);

  const closed =
    !adminProxy &&
    !inviteBypass &&
    !!registrationsClosedAtIso &&
    Number.isFinite(Date.parse(registrationsClosedAtIso));
  const now = Date.now();
  const afterEnd =
    !adminProxy &&
    !inviteBypass &&
    !closed &&
    ((registrationDeadline
      ? (() => {
          const m = registrationDeadline.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (!m) return false;
          return now >= new Date(+m[1], +m[2] - 1, +m[3], 23, 59).getTime();
        })()
      : false) ||
      (registrationEndIso ? now >= Date.parse(registrationEndIso) : false));

  const onInvalid = (errors: Record<string, unknown>) => {
    const firstErrorId = Object.keys(errors)[0];
    setFormError("Please fix the highlighted fields before submitting.");
    if (firstErrorId) {
      const el =
        document.getElementById(`photo-${firstErrorId}`) ??
        document.querySelector(`[name="${firstErrorId}"], [name^="${firstErrorId}."]`);
      (el as HTMLElement | null)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const onSubmit = async (values: Record<string, unknown>) => {
    if (preview) {
      setPreviewAck(true);
      setFormError(null);
      return;
    }
    if (!eventId) {
      setFormError("Missing event. Open this form from an event registration link.");
      return;
    }
    if (closed) {
      setFormError("Registrations are closed for this event.");
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    setAdminSuccess(null);
    try {
      const hasFee = typeof registrationFee === "number" && registrationFee > 0;
      if (eventHasFees && !hasFee && !afterEnd && !adminProxy) {
        throw new Error(
          "Registration fee could not be determined for this event. Please refresh the page or contact the organizer."
        );
      }
      if (adminProxy && eventHasFees && !hasFee) {
        throw new Error(
          "Registration fee could not be determined for this event. Set a fee tier before registering on behalf."
        );
      }
      const needsPayment = adminProxy ? hasFee : hasFee && !afterEnd;

      const payload: Record<string, unknown> = {
        ...values,
        eventId,
        ...(inviteBypass && inviteToken ? { invite: inviteToken } : {}),
        // Paid registrations start as drafts; the Stripe webhook confirms them
        // and sends the email after payment succeeds.
        ...(adminProxy
          ? {}
          : needsPayment
            ? { isDraft: true, paymentStatus: "pending_payment" }
            : afterEnd
              ? { isDraft: false, paymentStatus: "waitlisted_no_payment" }
              : {}),
      };

      for (const field of enabledFields) {
        if (kind(field) === "photo") {
          const file = photoFiles[field.id];
          if (file) {
            // Storage rules only allow unauthenticated first-time uploads under registration-photos/
            const path = registrationPhotoPath(eventId, file);
            const ref = storageRef(storage, path);
            try {
              await uploadBytes(ref, file, {
                contentType: registrationPhotoType(file) ?? file.type,
              });
              payload[field.id] = await getDownloadURL(ref);
            } catch (uploadErr) {
              console.error("Photo upload failed", uploadErr);
              throw new Error(
                `Photo upload failed for "${field.label}". Try a smaller JPG or PNG (under 20MB) and submit again.`
              );
            }
          } else if (field.required && !values[field.id]) {
            throw new Error(`Please upload: ${field.label}`);
          }
        }
        if (kind(field) === "signature") {
          const stored = values[field.id];
          const fromForm = isSignatureDataUrl(stored) ? stored : null;
          const pad = sigRefs.current[field.id];
          const fromPad =
            pad && !pad.isEmpty() ? pad.getCanvas().toDataURL("image/png") : null;
          const dataUrl = fromForm ?? fromPad;
          if (dataUrl) {
            payload[field.id] = dataUrl;
          } else if (field.required) {
            throw new Error(`Please sign: ${field.label}`);
          }
        }
      }

      if (adminProxy) {
        if (!user) throw new Error("Sign in as an admin to register on behalf.");
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/events/${eventId}/registrations`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error ?? "Registration failed");
        const registrationId = String(data.registrationId ?? data.id ?? "");
        const sentTo = typeof data.sentTo === "string" ? data.sentTo : null;
        const msg = sentTo
          ? `Payment email sent to ${sentTo}.`
          : "Registration created (no email on file).";
        setAdminSuccess(msg);
        setDone(true);
        onAdminProxySuccess?.({ registrationId, sentTo });
        return;
      }

      const res = await fetch(`/api/events/${eventId}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Registration failed");

      if (needsPayment) {
        // Create a Stripe checkout session and redirect; the webhook confirms
        // the registration after payment.
        const regId = String(data.id ?? "");
        if (!regId) throw new Error("Registration saved but no ID returned.");

        const siteOrigin = publicSiteUrl();
        const cancelUrl = `${siteOrigin}/checkout/resume?eventId=${eventId}&registrationId=${regId}`;

        const checkoutRes = await fetch("/api/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [
              {
                id: `reg_${regId}`,
                type: "registration",
                title: eventTitle || `${formDef.name} Registration`,
                amount: registrationFee ?? 0,
                metadata: { eventId, registrationId: regId },
              },
            ],
            cancelUrl,
            customerEmail: typeof values.email === "string" ? values.email : undefined,
          }),
        });
        const checkoutData = await checkoutRes.json().catch(() => ({}));
        if (!checkoutRes.ok) {
          throw new Error(checkoutData?.error ?? "Failed to create payment session.");
        }
        if (!checkoutData?.url) throw new Error("No checkout URL returned.");

        window.location.assign(checkoutData.url);
        return;
      }

      setDone(true);
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : "Registration failed");
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (done) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            {adminProxy ? "Registration created" : "Registration received"}
          </CardTitle>
          <CardDescription>
            {adminProxy
              ? adminSuccess || "Payment email sent."
              : afterEnd
                ? "You have been added to the waitlist."
                : "Thank you — your registration was submitted."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (previewAck) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Preview check passed</CardTitle>
          <CardDescription>
            Validation succeeded. No data was saved — this is only a template preview.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" variant="outline" onClick={() => setPreviewAck(false)}>
            Back to form
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-12 max-w-4xl mx-auto">
      <div className="text-center space-y-4 mb-4">
        <h1 className="text-4xl md:text-5xl font-extrabold tracking-tight">Registration</h1>
        <h2 className="text-2xl text-muted-foreground">{eventTitle || formDef.name}</h2>
        <FormIntro
          description={formDef.description}
          adminProxy={adminProxy}
          registrationFee={!preview ? registrationFee : undefined}
          afterEnd={!preview && !adminProxy && afterEnd}
        />
        {!preview && inviteBypass ? (
          <p className="text-sm font-medium text-[#1a3556] dark:text-[#ffd700]">
            You are registering with an invite link. This completes a normal registration (not
            waitlist).
          </p>
        ) : null}
        {!preview && !eventId && (
          <p className="text-sm text-destructive">
            This form must be opened with an event link (?eventId=…).
          </p>
        )}
      </div>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit, onInvalid)} className="space-y-8">
          {sections.map((section) => {
            const sectionFields = enabledFields.filter((f) => f.sectionId === section.id);
            const body = section.body?.trim() ?? "";
            if (!sectionFields.length && !body) return null;
            const tint = sectionTintStyle(section.color);

            const agreementFields = sectionFields.filter(
              (f) => kind(f) === "signature" && signatureAgreementText(f)
            );
            const photoFields = sectionFields.filter((f) => kind(f) === "photo");
            const mainFields = sectionFields.filter(
              (f) => kind(f) !== "photo" && !(kind(f) === "signature" && signatureAgreementText(f))
            );

            return (
              <div key={section.id} className="space-y-8">
                {mainFields.length > 0 || body ? (
                  <Card style={tint}>
                    <CardHeader>
                      <CardTitle>{section.title}</CardTitle>
                    </CardHeader>
                    <CardContent className={body ? "space-y-6" : undefined}>
                      {body ? <SectionBody body={body} /> : null}
                      {mainFields.length > 0 ? renderFieldGrid(mainFields) : null}
                    </CardContent>
                  </Card>
                ) : null}

                {photoFields.map((field) => (
                  <Card key={field.id} id={`photo-${field.id}`} style={tint}>
                    <CardHeader>
                      <CardTitle>{fieldLabelContent(field, { label: "Player Photo" })}</CardTitle>
                    </CardHeader>
                    <CardContent>{renderField(field)}</CardContent>
                  </Card>
                ))}

                {agreementFields.map((field) => (
                  <Fragment key={field.id}>{renderLegalSignatureCard(field, tint)}</Fragment>
                ))}
              </div>
            );
          })}

          {formError && <p className="text-sm text-destructive">{formError}</p>}

          <div className="flex items-center justify-end gap-3 w-full pt-2">
            <Button
              type="submit"
              size="sm"
              className="h-10 min-w-[120px] px-5 font-semibold text-sm"
              disabled={isSubmitting || (!preview && (!eventId || (!adminProxy && closed)))}
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : adminProxy ? (
                "Create & email pay link →"
              ) : (
                "Submit →"
              )}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );

  function pairItemClass(field: RegistrationFormField) {
    return cn(
      "min-w-0 gap-2 md:row-span-2 md:grid-rows-subgrid md:gap-0",
      isFullWidthField(field, kind) && "md:col-span-2"
    );
  }

  function renderFieldGrid(fields: RegistrationFormField[]) {
    const title = fields.find((f) => f.id === "title");
    const firstName = fields.find((f) => f.id === "firstName");
    const lastName = fields.find((f) => f.id === "lastName");
    const useNameRow = !!(title && firstName && lastName);
    const rest = useNameRow
      ? fields.filter((f) => !["title", "firstName", "lastName"].includes(f.id))
      : fields;

    return (
      <div className="space-y-6">
        {useNameRow ? (
          <div className="grid grid-cols-1 gap-x-6 gap-y-6 md:grid-cols-3 md:gap-y-0">
            {renderField(title!)}
            {renderField(firstName!)}
            {renderField(lastName!)}
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-x-6 gap-y-6 md:grid-cols-2 md:gap-y-0">
          {rest.map((field) => (
            <Fragment key={field.id}>{renderField(field)}</Fragment>
          ))}
        </div>
      </div>
    );
  }

  function renderLegalSignatureCard(
    field: RegistrationFormField,
    tint?: { backgroundColor: string; boxShadow: string }
  ) {
    const body = signatureAgreementText(field);
    return (
      <Card key={field.id} id={`sig-${field.id}`} style={tint}>
        <CardHeader>
          <CardTitle className="text-destructive">{fieldLabelContent(field)}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6 text-sm">
          <div className="max-h-64 overflow-y-auto p-4 border rounded-md whitespace-pre-wrap leading-relaxed text-muted-foreground bg-muted/30">
            {body}
          </div>
          <div
            className="border-2 border-dashed border-primary/20 bg-background rounded-md relative touch-none"
            style={{ height: 200 }}
          >
            <SignatureCanvas
              key={field.id}
              ref={(r) => {
                sigRefs.current[field.id] = r;
              }}
              penColor={sigPenColor}
              canvasProps={{
                className: "w-full h-full absolute inset-0 cursor-crosshair rounded-md",
                style: { backgroundColor: sigCanvasBg },
              }}
              onEnd={() => {
                const pad = sigRefs.current[field.id];
                if (pad && !pad.isEmpty()) {
                  form.setValue(field.id as any, pad.getCanvas().toDataURL("image/png"), {
                    shouldValidate: true,
                  });
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="absolute top-2 right-2 text-xs h-7"
              onClick={() => {
                sigRefs.current[field.id]?.clear();
                form.setValue(field.id as any, "", { shouldValidate: true });
              }}
            >
              Clear
            </Button>
          </div>
          {fieldSublabel(catalog, field.type) ? (
            <p className="text-xs text-muted-foreground text-center">
              {fieldSublabel(catalog, field.type)}
            </p>
          ) : null}
          <FormField
            control={form.control}
            name={field.id as any}
            render={() => <FormMessage />}
          />
        </CardContent>
      </Card>
    );
  }

  function renderField(field: RegistrationFormField) {
    if (kind(field) === "photo") {
      return (
        <div className="flex flex-col md:flex-row gap-4 items-start">
          <div className="flex-1 space-y-2">
            <FormLabel>Upload Photo{field.required ? "*" : ""}</FormLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="gap-2"
                onClick={() => {
                  const input = document.getElementById(
                    `photo-input-${field.id}`
                  ) as HTMLInputElement | null;
                  input?.click();
                }}
              >
                <Upload className="h-4 w-4" />
                Choose Photo
              </Button>
              <input
                id={`photo-input-${field.id}`}
                type="file"
                accept={REGISTRATION_PHOTO_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  const invalid = file ? registrationPhotoError(file) : null;
                  setPhotoErrors((p) => ({ ...p, [field.id]: invalid }));
                  if (invalid) {
                    e.target.value = "";
                    return;
                  }
                  setPhotoFiles((p) => ({ ...p, [field.id]: file }));
                  if (file) {
                    const url = URL.createObjectURL(file);
                    setPhotoPreviews((p) => ({ ...p, [field.id]: url }));
                    form.setValue(field.id as any, "pending", { shouldValidate: true });
                  } else {
                    setPhotoPreviews((p) => ({ ...p, [field.id]: null }));
                    form.setValue(field.id as any, "", { shouldValidate: true });
                  }
                }}
              />
              {(photoFiles[field.id] || photoPreviews[field.id]) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="gap-2 text-muted-foreground"
                  onClick={() => {
                    setPhotoFiles((p) => ({ ...p, [field.id]: null }));
                    setPhotoErrors((p) => ({ ...p, [field.id]: null }));
                    setPhotoPreviews((p) => ({ ...p, [field.id]: null }));
                    form.setValue(field.id as any, "");
                  }}
                >
                  <X className="h-4 w-4" /> Clear
                </Button>
              )}
            </div>
            {photoErrors[field.id] && (
              <p role="alert" className="text-sm text-destructive">
                {photoErrors[field.id]}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Photos only, such as JPG, PNG, or HEIC (max 20MB).
            </p>
            {fieldSublabel(catalog, field.type) ? (
              <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
            ) : null}
            <FormField
              control={form.control}
              name={field.id as any}
              render={() => <FormMessage />}
            />
          </div>
          <div className="h-28 w-28 rounded-md border bg-muted/40 flex items-center justify-center overflow-hidden text-xs text-muted-foreground shrink-0">
            {photoPreviews[field.id] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={photoPreviews[field.id]!}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              "No file selected"
            )}
          </div>
        </div>
      );
    }

    if (kind(field) === "signature") {
      if (signatureAgreementText(field)) {
        return renderLegalSignatureCard(field);
      }
      return (
        <div className={pairItemClass(field)}>
          <FormLabel className={pairLabelClass}>
            {fieldLabelContent(field)}
          </FormLabel>
          <div className={pairControlClass}>
          <div
            className="border-2 border-dashed border-primary/20 bg-background rounded-md relative touch-none overflow-hidden"
            style={{ height: 160 }}
          >
            <SignatureCanvas
              key={field.id}
              ref={(r) => {
                sigRefs.current[field.id] = r;
              }}
              penColor={sigPenColor}
              canvasProps={{
                className: "w-full h-full absolute inset-0 cursor-crosshair rounded-md",
                style: { backgroundColor: sigCanvasBg },
              }}
              onEnd={() => {
                const pad = sigRefs.current[field.id];
                if (pad && !pad.isEmpty()) {
                  form.setValue(field.id as any, pad.getCanvas().toDataURL("image/png"), {
                    shouldValidate: true,
                  });
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="absolute top-2 right-2 text-xs h-7"
              onClick={() => {
                sigRefs.current[field.id]?.clear();
                form.setValue(field.id as any, "", { shouldValidate: true });
              }}
            >
              Clear
            </Button>
          </div>
          {fieldSublabel(catalog, field.type) ? (
            <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
          ) : null}
          </div>
        </div>
      );
    }

    if (kind(field) === "skillsGrid") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={() => (
            <FormItem className={pairItemClass(field)}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={pairControlClass}>
              <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                {(field.skillKeys ?? []).map((s) => (
                  <FormField
                    key={s.key}
                    control={form.control}
                    name={`${field.id}.${s.key}` as any}
                    render={({ field: sf }) => (
                      <FormItem>
                        <FormLabel className="text-xs">{s.label}</FormLabel>
                        <FormControl>
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            name={sf.name}
                            onBlur={sf.onBlur}
                            ref={sf.ref}
                            placeholder={fieldExample(catalog, field.type) || undefined}
                            value={numberControlValue(sf.value)}
                            onChange={(e) =>
                              sf.onChange(e.target.value === "" ? "" : e.target.valueAsNumber)
                            }
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ))}
              </div>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "matrix") {
      const columns = field.matrixColumns ?? [];
      const rows = field.matrixRows ?? [];
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={() => (
            <FormItem className={pairItemClass(field)}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={pairControlClass}>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm min-w-[28rem]">
                  <thead>
                    <tr className="border-b bg-muted/40">
                      <th className="text-left p-2 font-medium w-32" />
                      {columns.map((col) => (
                        <th key={col.key} className="p-2 font-medium text-center whitespace-nowrap">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <FormField
                        key={row.key}
                        control={form.control}
                        name={`${field.id}.${row.key}` as any}
                        render={({ field: rf }) => (
                          <tr className="border-b last:border-0">
                            <td className="p-2 font-medium whitespace-nowrap">{row.label}</td>
                            {columns.map((col) => (
                              <td key={col.key} className="p-2 text-center">
                                <input
                                  type="radio"
                                  className="h-4 w-4 accent-primary"
                                  name={`${field.id}-${row.key}`}
                                  value={col.key}
                                  checked={rf.value === col.key}
                                  onChange={() => rf.onChange(col.key)}
                                  onBlur={rf.onBlur}
                                  aria-label={`${row.label}: ${col.label}`}
                                />
                              </td>
                            ))}
                          </tr>
                        )}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "checkbox") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={({ field: f }) => (
            <FormItem className={cn(pairItemClass(field), "gap-1")}>
              <div className="space-y-1 md:row-span-2">
                <div className="flex items-center gap-2">
                  <FormControl>
                    <Checkbox checked={!!f.value} onCheckedChange={f.onChange} />
                  </FormControl>
                  <FormLabel className="font-normal cursor-pointer">
                    {fieldLabelContent(field, { requiredMark: false })}
                  </FormLabel>
                </div>
                {fieldSublabel(catalog, field.type) ? (
                  <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
                ) : null}
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "checkboxGroup") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={({ field: f }) => (
            <FormItem className={pairItemClass(field)}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field, { requiredMark: false })}
              </FormLabel>
              <div className={pairControlClass}>
              <div className="space-y-2">
                {(field.options ?? []).map((opt) => {
                  const checked = Array.isArray(f.value) && f.value.includes(opt);
                  return (
                    <label key={opt} className="flex items-center gap-2 text-sm cursor-pointer">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(v) => {
                          const cur = Array.isArray(f.value) ? [...f.value] : [];
                          if (v === true) f.onChange([...cur, opt]);
                          else f.onChange(cur.filter((x) => x !== opt));
                        }}
                      />
                      {opt}
                    </label>
                  );
                })}
              </div>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "select") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={({ field: f }) => (
            <FormItem className={cn(pairItemClass(field), "w-full")}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={pairControlClass}>
              <Select
                onValueChange={f.onChange}
                value={typeof f.value === "string" && f.value ? f.value : undefined}
              >
                <FormControl>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select…" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {(field.options ?? []).map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {opt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "radio") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={({ field: f }) => (
            <FormItem className={cn(pairItemClass(field), "w-full")}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={cn(pairControlClass, "space-y-3")}>
              <FormControl>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {(field.options ?? []).map((opt) => {
                    const inputId = `${field.id}-${opt}`;
                    return (
                      <label
                        key={opt}
                        htmlFor={inputId}
                        className="flex items-center gap-2 text-sm cursor-pointer"
                      >
                        <input
                          id={inputId}
                          type="radio"
                          className="h-4 w-4 accent-primary"
                          name={field.id}
                          value={opt}
                          checked={f.value === opt}
                          onChange={() => f.onChange(opt)}
                          onBlur={f.onBlur}
                        />
                        {opt}
                      </label>
                    );
                  })}
                </div>
              </FormControl>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    if (kind(field) === "textarea") {
      return (
        <FormField
          control={form.control}
          name={field.id as any}
          render={({ field: f }) => (
            <FormItem className={pairItemClass(field)}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={pairControlClass}>
              <FormControl>
                <Textarea
                  name={f.name}
                  onBlur={f.onBlur}
                  ref={f.ref}
                  rows={3}
                  placeholder={fieldExample(catalog, field.type) || undefined}
                  value={typeof f.value === "string" ? f.value : String(f.value ?? "")}
                  onChange={(e) => f.onChange(e.target.value)}
                />
              </FormControl>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
          )}
        />
      );
    }

    return (
      <FormField
        control={form.control}
        name={field.id as any}
        render={({ field: f }) => (
            <FormItem className={cn(pairItemClass(field), "w-full")}>
              <FormLabel className={pairLabelClass}>
                {fieldLabelContent(field)}
              </FormLabel>
              <div className={pairControlClass}>
              <FormControl>
                <Input
                  type={
                    kind(field) === "email"
                      ? "email"
                      : kind(field) === "tel"
                        ? "tel"
                        : kind(field) === "number" || kind(field) === "rating"
                          ? "number"
                          : kind(field) === "date"
                            ? "date"
                            : "text"
                  }
                  name={f.name}
                  onBlur={f.onBlur}
                  ref={f.ref}
                  placeholder={fieldExample(catalog, field.type) || undefined}
                  value={
                    kind(field) === "number" || kind(field) === "rating"
                      ? numberControlValue(f.value)
                      : typeof f.value === "string"
                        ? f.value
                        : String(f.value ?? "")
                  }
                  onChange={(e) =>
                    kind(field) === "number" || kind(field) === "rating"
                      ? f.onChange(e.target.value === "" ? "" : e.target.valueAsNumber)
                      : f.onChange(e.target.value)
                  }
                />
              </FormControl>
              {fieldSublabel(catalog, field.type) ? (
                <p className="text-xs text-muted-foreground">{fieldSublabel(catalog, field.type)}</p>
              ) : null}
              <FormMessage />
              </div>
            </FormItem>
        )}
      />
    );
  }
}
