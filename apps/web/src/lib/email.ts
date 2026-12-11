import Mailjet from "node-mailjet";
import type { ConfirmationEmailField } from "./registration-forms/confirmation-email-fields";
import { publicSiteUrl } from "./site-url";

// Lazily initialised so the constructor never runs at build/import time
// (env vars are only injected at runtime, not during `next build`).
let _mailjet: ReturnType<typeof Mailjet.apiConnect> | null = null;
function getMailjet() {
    if (!_mailjet) {
        const apiKey = process.env.MAILJET_API_KEY?.trim();
        const apiSecret = process.env.MAILJET_API_SECRET?.trim();
        if (!apiKey || !apiSecret) {
            throw new Error("MAILJET_API_KEY and MAILJET_API_SECRET must be set");
        }
        _mailjet = Mailjet.apiConnect(apiKey, apiSecret);
    }
    return _mailjet;
}

function FROM_EMAIL() {
    return process.env.EMAIL_FROM?.trim() || "noreply@burhanisportsclub.com";
}
function FROM_NAME() {
    return process.env.EMAIL_FROM_NAME?.trim() || "Burhani Sports Club";
}
function SITE_URL() {
    return publicSiteUrl();
}
function LOGO_URL() {
    return process.env.EMAIL_LOGO_URL?.trim() || `${SITE_URL()}/images/bsclogo.png`;
}

async function sendEmail(opts: { to: string; subject: string; html: string }) {
    const result = await getMailjet()
        .post("send", { version: "v3.1" })
        .request({
            Messages: [
                {
                    From: { Email: FROM_EMAIL(), Name: FROM_NAME() },
                    To: [{ Email: opts.to }],
                    Subject: opts.subject,
                    HTMLPart: opts.html,
                },
            ],
        });
    const body = result.body as {
        Messages?: Array<{ Status?: string; Errors?: Array<{ ErrorMessage?: string }> }>;
    };
    const msg = body.Messages?.[0];
    if (msg?.Status && msg.Status !== "success") {
        const detail = msg.Errors?.[0]?.ErrorMessage || msg.Status;
        throw new Error(`Mailjet error: ${detail}`);
    }
    return body;
}


// ── Brand ────────────────────────────────────────────────────────────────────
const brand = {
    navy:       "#1a3556",
    navyDark:   "#122540",
    gold:       "#FFD700",
    goldDark:   "#e6c200",
    white:      "#ffffff",
    offWhite:   "#f8fafc",
    border:     "#e2e8f0",
    text:       "#1e293b",
    muted:      "#64748b",
};


// ── Shared layout ────────────────────────────────────────────────────────────
function baseLayout(bodyContent: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>Burhani Sports Club</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    /* Keep gold-on-light labels navy — Apple Mail / Outlook dark mode force white text. */
    @media (prefers-color-scheme: dark) {
      .email-cta,
      .email-cta-label,
      .email-gold-label {
        color: ${brand.navyDark} !important;
        -webkit-text-fill-color: ${brand.navyDark} !important;
        background-color: ${brand.gold} !important;
      }
    }
    [data-ogsc] .email-cta,
    [data-ogsc] .email-cta-label,
    [data-ogsc] .email-gold-label {
      color: ${brand.navyDark} !important;
      -webkit-text-fill-color: ${brand.navyDark} !important;
      background-color: ${brand.gold} !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${brand.offWhite};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${brand.text};">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${brand.offWhite};padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

          <!-- Header -->
          <tr>
            <td style="background:${brand.navy};border-radius:12px 12px 0 0;padding:0;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:24px 32px;" valign="middle">
                    <table cellpadding="0" cellspacing="0">
                      <tr>
                        <td style="padding-right:16px;" valign="middle">
                          <img src="${LOGO_URL()}" alt="BSC Logo" width="52" height="52"
                            style="display:block;width:52px;height:52px;object-fit:contain;border-radius:6px;" />
                        </td>
                        <td valign="middle">
                          <span style="font-size:20px;font-weight:800;color:${brand.gold};letter-spacing:-0.3px;display:block;line-height:1.1;">
                            Burhani Sports Club
                          </span>
                          <span style="font-size:12px;color:rgba(255,255,255,0.6);letter-spacing:0.5px;text-transform:uppercase;">
                            Houston, Texas
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <!-- Gold accent bar -->
                <tr>
                  <td style="background:${brand.gold};height:3px;line-height:3px;font-size:1px;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="background:${brand.white};border:1px solid ${brand.border};border-top:none;border-radius:0 0 12px 12px;padding:40px 40px 36px;">
              ${bodyContent}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 0 8px;text-align:center;">
              <p style="margin:0 0 4px;font-size:12px;color:${brand.muted};">
                Burhani Sports Club &middot; Houston, TX
              </p>
              <p style="margin:0;font-size:12px;color:${brand.muted};">
                <a href="${SITE_URL()}" style="color:${brand.navy};text-decoration:none;">burhanisportsclub.com</a>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function ctaButton(href: string, label: string): string {
    const labelColor = `color:${brand.navyDark} !important;-webkit-text-fill-color:${brand.navyDark};`;
    return `<table cellpadding="0" cellspacing="0" style="margin:0 auto;">
      <tr>
        <td bgcolor="${brand.gold}" style="background-color:${brand.gold};border-radius:8px;">
          <a href="${href}" class="email-cta"
            style="display:inline-block;background-color:${brand.gold};${labelColor}font-weight:800;font-size:16px;padding:14px 36px;border-radius:8px;text-decoration:none;letter-spacing:0.2px;">
            <span class="email-cta-label" style="${labelColor}font-weight:800;">${label}</span>
          </a>
        </td>
      </tr>
    </table>`;
}

/** Multiple gold CTAs in one row (email-safe table). */
function ctaButtonRow(buttons: { href: string; label: string }[]): string {
    if (buttons.length === 0) return "";
    if (buttons.length === 1) return ctaButton(buttons[0].href, buttons[0].label);
    const labelColor = `color:${brand.navyDark} !important;-webkit-text-fill-color:${brand.navyDark};`;
    const cells = buttons
        .map(
            (b) => `<td bgcolor="${brand.gold}" style="background-color:${brand.gold};border-radius:8px;">
          <a href="${b.href}" class="email-cta"
            style="display:inline-block;background-color:${brand.gold};${labelColor}font-weight:800;font-size:13px;padding:12px 16px;border-radius:8px;text-decoration:none;letter-spacing:0.2px;white-space:nowrap;">
            <span class="email-cta-label" style="${labelColor}font-weight:800;">${b.label}</span>
          </a>
        </td>`
        )
        .join(
            `<td width="10" style="width:10px;font-size:1px;line-height:1px;">&nbsp;</td>`
        );
    return `<table cellpadding="0" cellspacing="0" align="center" style="margin:0 auto;">
      <tr>${cells}</tr>
    </table>`;
}

function divider(): string {
    return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0;">
      <tr><td style="border-top:1px solid ${brand.border};font-size:1px;line-height:1px;">&nbsp;</td></tr>
    </table>`;
}

// ── 1. Registration Confirmation ─────────────────────────────────────────────

interface RegistrationConfirmationParams {
    to: string;
    name: string;
    eventTitle: string;
    eventId: string;
    registrationId: string;
    amount?: number;
    registrationDetails?: Record<string, unknown> | null;
    /** Saved form fields, in form order. Omit the form copy when this is empty. */
    fields?: ConfirmationEmailField[];
}

export async function sendRegistrationConfirmation(params: RegistrationConfirmationParams) {
    const { to, name, eventTitle, registrationId, amount, registrationDetails, fields = [] } = params;

    const escapeHtml = (s: string): string =>
        s
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/\"/g, "&quot;")
            .replace(/'/g, "&#39;");

    const safeHttpUrl = (s: string): string => {
        const trimmed = s.trim();
        if (!/^https?:\/\//i.test(trimmed)) return "";
        return trimmed;
    };

    const details = registrationDetails ?? {};

    const scalar = (value: unknown): string => {
        if (value === null || value === undefined) return "";
        if (typeof value === "boolean") return value ? "Yes" : "No";
        if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
        if (typeof value === "string") return value.trim();
        return "";
    };

    const named = (items: { key: string; label: string }[] | undefined, key: string): string =>
        items?.find((item) => item.key === key)?.label || key;

    const formatAnswer = (field: ConfirmationEmailField, value: unknown): string => {
        if (field.behavior === "signature" || field.behavior === "photo") return "";
        if (field.behavior === "checkbox") {
            if (value === true) return "Yes";
            if (value === false) return "No";
            return "";
        }
        if (field.behavior === "checkboxGroup" && Array.isArray(value)) {
            return value.map((item) => scalar(item)).filter(Boolean).join(", ");
        }
        if (
            field.behavior === "skillsGrid" &&
            value &&
            typeof value === "object" &&
            !Array.isArray(value)
        ) {
            return Object.entries(value as Record<string, unknown>)
                .map(([key, entry]) => {
                    const formatted = scalar(entry);
                    if (!formatted) return "";
                    return `${named(field.skillKeys, key)}: ${formatted}`;
                })
                .filter(Boolean)
                .join(" | ");
        }
        if (field.behavior === "matrix" && value && typeof value === "object" && !Array.isArray(value)) {
            return Object.entries(value as Record<string, unknown>)
                .map(([key, entry]) => {
                    const formatted = scalar(entry);
                    if (!formatted) return "";
                    return `${named(field.matrixRows, key)}: ${named(field.matrixColumns, formatted)}`;
                })
                .filter(Boolean)
                .join(" | ");
        }
        return scalar(value);
    };

    const textRow = (label: string, value: string): string => `<tr>
              <td style="font-size:13px;color:${brand.muted};padding:6px 0;vertical-align:top;">${escapeHtml(label)}</td>
              <td style="font-size:13px;color:${brand.text};text-align:right;padding:6px 0;max-width:320px;word-break:break-word;">${escapeHtml(value)}</td>
            </tr>`;

    const detailRows = fields
        .map((field) => {
            if (field.behavior === "signature") return "";
            const raw = details[field.id];
            const label = field.label.trim() || field.id;
            if (field.behavior === "photo") {
                const text = scalar(raw);
                const url = safeHttpUrl(text);
                if (!text) return "";
                const escapedLabel = escapeHtml(label);
                if (!url) return textRow(label, text);
                const escapedUrl = escapeHtml(url);
                return `<tr>
                  <td style="font-size:13px;color:${brand.muted};padding:6px 0;vertical-align:top;">${escapedLabel}</td>
                  <td style="font-size:13px;color:${brand.text};text-align:right;padding:6px 0;max-width:320px;">
                    <div style="display:inline-block;text-align:right;">
                      <img src="${escapedUrl}"
                        alt="${escapedLabel}"
                        width="220"
                        style="display:block;max-width:220px;width:100%;height:auto;border-radius:10px;border:1px solid ${brand.border};margin-left:auto;background:${brand.white};" />
                      <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer"
                        style="display:inline-block;margin-top:6px;font-size:12px;color:${brand.gold};text-decoration:none;word-break:break-all;">
                        View photo link
                      </a>
                    </div>
                  </td>
                </tr>`;
            }
            const formatted = formatAnswer(field, raw);
            if (!formatted) return "";
            return textRow(label, formatted);
        })
        .filter(Boolean)
        .join("");

    const amountRow = amount
        ? `<tr>
            <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Registration Fee</td>
            <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">$${amount.toFixed(2)}</td>
           </tr>`
        : "";

    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};">Registration Successful!</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};">
        Hi <strong style="color:${brand.text};">${name}</strong>, your registration is confirmed and payment is complete.
      </p>

      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td colspan="2" style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;">
            Confirmation Details
          </td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Event</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${eventTitle}</td>
        </tr>
        ${amountRow}
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:10px;">Reference</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:10px;color:${brand.text};">${registrationId}</td>
        </tr>
      </table>

      ${detailRows
        ? `<table width="100%" cellpadding="0" cellspacing="0"
            style="background:${brand.white};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
            <tr>
              <td colspan="2" style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;">
                Submitted Form Copy
              </td>
            </tr>
            ${detailRows}
          </table>`
        : ""}

      <p style="margin:0 0 10px;font-size:14px;color:${brand.muted};">
        Keep this email for your records. A separate payment confirmation email is also sent after successful payment.
      </p>

      ${divider()}
      <p style="margin:0;font-size:12px;color:${brand.muted};text-align:center;">
        If any detail above needs correction, reply to this email with your registration reference.
      </p>
    `);

    return sendEmail({
        to,
        subject: `Registration successful — ${eventTitle}`,
        html,
    });
}

// ── 2. Payment Receipt ───────────────────────────────────────────────────────

interface PaymentReceiptParams {
    to: string;
    name: string;
    eventTitle: string;
    amountPaid: number;
    registrationId?: string;
}

export async function sendPaymentReceipt(params: PaymentReceiptParams) {
    const { to, name, eventTitle, amountPaid, registrationId } = params;

    const refRow = registrationId
        ? `<tr>
            <td style="font-size:13px;color:${brand.muted};padding-top:8px;border-top:1px solid ${brand.border};">Reference</td>
            <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;border-top:1px solid ${brand.border};color:${brand.text};">${registrationId}</td>
           </tr>`
        : "";

    const html = baseLayout(`
      <!-- Checkmark circle using table for email-client compatibility -->
      <table cellpadding="0" cellspacing="0" style="margin:0 auto 24px;">
        <tr>
          <td width="80" height="80" align="center" valign="middle"
            style="width:80px;height:80px;background:#dcfce7;border-radius:50%;">
            <img src="https://em-content.zobj.net/source/google/387/check-mark-button_2705.png"
              alt="✓" width="40" height="40"
              style="display:block;width:40px;height:40px;" />
          </td>
        </tr>
      </table>

      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Payment Confirmed!</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, your spot is locked in.
      </p>

      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td colspan="2" style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;">
            Payment Summary
          </td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Event</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${eventTitle}</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};margin-top:8px;">Amount Paid</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            $${amountPaid.toFixed(2)}
          </td>
        </tr>
        ${refRow}
      </table>

      <p style="margin:0 0 6px;font-size:15px;color:${brand.muted};">
        Your spot in the tournament is confirmed. We'll be in touch with further details as the event approaches.
      </p>
      ${divider()}
      <p style="margin:0;font-size:12px;color:${brand.muted};text-align:center;">
        A Stripe receipt has also been sent to this email address by our payment processor.
      </p>
    `);

    return sendEmail({
        to,
        subject: `Payment confirmed — ${eventTitle}`,
        html,
    });
}

// ── Token wallet purchase receipt ────────────────────────────────────────────

interface TokenPurchaseReceiptParams {
    to: string;
    name: string;
    tokenAmount: number;
    amountPaid: number;
    packageLabel?: string | null;
    balanceAfter: number;
    sessionId?: string | null;
}

export async function sendTokenPurchaseReceipt(params: TokenPurchaseReceiptParams) {
    const { to, name, tokenAmount, amountPaid, packageLabel, balanceAfter, sessionId } = params;
    const label = packageLabel || `${tokenAmount} tokens`;

    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Tokens added</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, your wallet has been updated.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Package</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${label}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Tokens credited</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokenAmount}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${balanceAfter}</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">Amount paid</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            $${amountPaid.toFixed(2)}
          </td>
        </tr>
        ${sessionId ? `<tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Reference</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${sessionId}</td>
        </tr>` : ""}
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
      <p style="margin:24px 0 0;font-size:12px;color:${brand.muted};text-align:center;">
        A Stripe receipt may also be sent by our payment processor.
      </p>
    `);

    return sendEmail({
        to,
        subject: `Token purchase — ${tokenAmount} tokens`,
        html,
    });
}

export async function sendAutoReplenishReceipt(params: {
    to: string;
    name: string;
    tokenAmount: number;
    amountPaid: number;
    charges: number;
    balanceAfter: number;
    packageLabel?: string | null;
    eventSlug?: string | null;
}) {
    const { to, name, tokenAmount, amountPaid, charges, balanceAfter, packageLabel, eventSlug } = params;
    const label = packageLabel || `${tokenAmount} tokens`;

    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Auto replenish</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, we charged your card and added tokens to your wallet${eventSlug ? ` for <strong style="color:${brand.text};">${eventSlug}</strong>` : ""}.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        ${eventSlug ? `<tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Weekly event</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${eventSlug}</td>
        </tr>` : ""}
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Package</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${label}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Tokens credited</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokenAmount}</td>
        </tr>
        ${charges > 1 ? `<tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Charges</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${charges}</td>
        </tr>` : ""}
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${balanceAfter}</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">Amount paid</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            $${amountPaid.toFixed(2)}
          </td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: eventSlug
            ? `Token auto replenish — ${tokenAmount} tokens for ${eventSlug}`
            : `Token auto replenish — ${tokenAmount} tokens`,
        html,
    });
}

export async function sendAutoReplenishFailedEmail(params: {
    to: string;
    name: string;
    reason: string;
    needed: number;
    balance: number;
    eventSlug?: string | null;
}) {
    const { to, name, reason, needed, balance, eventSlug } = params;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Auto replenish failed</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, we could not charge your card to add tokens${eventSlug ? ` for <strong style="color:${brand.text};">${eventSlug}</strong>` : ""}.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        ${eventSlug ? `<tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Weekly event</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${eventSlug}</td>
        </tr>` : ""}
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Current balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${balance}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Tokens needed</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${needed}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Reason</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${reason}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "Fix payment method")}
    `);

    return sendEmail({
        to,
        subject: eventSlug
            ? `Token auto replenish failed — ${eventSlug}`
            : "Token auto replenish failed",
        html,
    });
}

export async function sendRsvpUnitPurchaseReceipt(params: {
    to: string;
    name: string;
    tokenAmount: number;
    amountPaid: number;
    balanceAfter: number;
    eventTitle: string;
}) {
    const { to, name, tokenAmount, amountPaid, balanceAfter, eventTitle } = params;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">RSVP purchase complete</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, we charged your card for ${tokenAmount} token${tokenAmount === 1 ? "" : "s"} to complete your RSVP for <strong style="color:${brand.text};">${eventTitle}</strong>.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Tokens purchased</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokenAmount}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${balanceAfter}</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">Amount paid</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            $${amountPaid.toFixed(2)}
          </td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: `RSVP purchase — ${tokenAmount} tokens for ${eventTitle}`,
        html,
    });
}

export async function sendRsvpPackagePurchaseReceipt(params: {
    to: string;
    name: string;
    tokenAmount: number;
    amountPaid: number;
    balanceAfter: number;
    eventTitle: string;
    packageLabel?: string | null;
}) {
    const { to, name, tokenAmount, amountPaid, balanceAfter, eventTitle, packageLabel } = params;
    const label = packageLabel || `${tokenAmount} tokens`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">RSVP purchase complete</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, we charged your card for the <strong style="color:${brand.text};">${label}</strong> package to complete your RSVP for <strong style="color:${brand.text};">${eventTitle}</strong>.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Package</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${label}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Tokens credited</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokenAmount}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${balanceAfter}</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">Amount paid</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            $${amountPaid.toFixed(2)}
          </td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: `RSVP package purchase — ${eventTitle}`,
        html,
    });
}

export async function sendBillingDisputeFrozenMemberEmail(params: {
    to: string;
    name: string;
    disputeId: string;
    amountCents: number;
    currency: string;
}) {
    const { to, name, disputeId, amountCents, currency } = params;
    const amount = (amountCents / 100).toFixed(2);
    const cur = (currency || "usd").toUpperCase();
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Wallet frozen</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, a payment dispute was opened on a charge linked to your account.
        Your wallet is frozen until a Super Admin reviews it. Token balances are not changed automatically.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Dispute</td>
          <td style="font-size:14px;font-weight:700;text-align:right;font-family:monospace;">${disputeId}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Amount</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${cur} ${amount}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: "Wallet frozen — payment dispute",
        html,
    });
}

export async function sendBillingDisputeFrozenAdminEmail(params: {
    to: string;
    adminName: string;
    memberName: string;
    memberEmail: string;
    memberUid: string;
    disputeId: string;
    amountLabel: string;
    status: string;
    reason: string;
}) {
    const {
        to,
        adminName,
        memberName,
        memberEmail,
        memberUid,
        disputeId,
        amountLabel,
        status,
        reason,
    } = params;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Dispute — wallet frozen</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${adminName}</strong>, a Stripe dispute froze a member wallet. No tokens were clawed back — review and adjust if needed.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Member</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${memberName}<br/><span style="font-weight:400;color:${brand.muted};">${memberEmail}</span></td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Dispute</td>
          <td style="font-size:14px;font-weight:700;text-align:right;font-family:monospace;">${disputeId}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Amount</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${amountLabel}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Status / reason</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${status} / ${reason}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/admin/members/${memberUid}?tab=wallet`, "Open member wallet")}
    `);

    return sendEmail({
        to,
        subject: `Dispute freeze: ${memberName}`,
        html,
    });
}

export async function sendWalletPinEmail(params: {
    to: string;
    name: string;
    pin: string;
    purposeLabel: string;
    expiresMinutes: number;
}) {
    const { to, name, pin, purposeLabel, expiresMinutes } = params;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Your security PIN</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, use this PIN to confirm your ${purposeLabel}.
      </p>
      <p style="margin:0 0 8px;font-size:36px;font-weight:900;letter-spacing:8px;text-align:center;color:${brand.navy};font-family:monospace;">
        ${pin}
      </p>
      <p style="margin:0 0 24px;font-size:13px;color:${brand.muted};text-align:center;">
        Expires in ${expiresMinutes} minutes. If you did not request this, ignore this email.
      </p>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "Open wallet")}
    `);

    return sendEmail({
        to,
        subject: `Wallet PIN: ${purposeLabel}`,
        html,
    });
}

export async function sendTokenTransferSentEmail(params: {
    to: string;
    name: string;
    amount: number;
    recipientName: string;
    recipientIts: string;
    balanceAfter: number;
}) {
    const { to, name, amount, recipientName, recipientIts, balanceAfter } = params;
    const tokensLabel = amount === 1 ? "1 token" : `${amount} tokens`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Transfer sent</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, you sent tokens to a club member.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Sent</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokensLabel}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">To</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${recipientName} (ITS# ${recipientIts})</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">New balance</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            ${balanceAfter}
          </td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: `Transfer sent — ${tokensLabel}`,
        html,
    });
}

export async function sendTokenTransferReceivedEmail(params: {
    to: string;
    name: string;
    amount: number;
    senderName: string;
    senderIts: string;
    balanceAfter: number;
}) {
    const { to, name, amount, senderName, senderIts, balanceAfter } = params;
    const tokensLabel = amount === 1 ? "1 token" : `${amount} tokens`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Transfer received</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, tokens were added to your wallet.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Received</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${tokensLabel}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">From</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${senderName} (ITS# ${senderIts})</td>
        </tr>
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:10px 0 0;border-top:1px solid ${brand.border};">New balance</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:10px 0 0;border-top:1px solid ${brand.border};">
            ${balanceAfter}
          </td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);

    return sendEmail({
        to,
        subject: `Transfer received — ${tokensLabel}`,
        html,
    });
}

// ── 3. Abandoned Cart Reminder ───────────────────────────────────────────────

interface AbandonedCartReminderParams {
    to: string;
    name: string;
    eventTitle: string;
    eventId: string;
    registrationId: string;
    amount?: number;
}

export async function sendAbandonedCartReminder(params: AbandonedCartReminderParams) {
    const { to, name, eventTitle, eventId, registrationId, amount } = params;
    const resumeUrl = `${SITE_URL()}/checkout/resume?eventId=${eventId}&registrationId=${registrationId}`;

    const amountRow = amount
        ? `<tr>
            <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Amount Due</td>
            <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">$${amount.toFixed(2)}</td>
           </tr>`
        : "";

    const html = baseLayout(`
      <!-- Gold accent top bar inside body -->
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
        <tr>
          <td style="background:${brand.gold};border-radius:6px;padding:12px 20px;">
            <span style="font-size:14px;font-weight:700;color:${brand.navy};">
              ⏰ &nbsp;Action Required — Payment Pending
            </span>
          </td>
        </tr>
      </table>

      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};">You left something behind!</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};">
        Hi <strong style="color:${brand.text};">${name}</strong>, your registration for
        <strong style="color:${brand.text};">${eventTitle}</strong> is saved — but your payment is still pending.
      </p>

      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:28px;">
        <tr>
          <td colspan="2" style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;">
            Pending Registration
          </td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:8px 0 0;">Event</td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0 0;">${eventTitle}</td>
        </tr>
        ${amountRow}
        <tr>
          <td colspan="2" style="font-size:13px;color:${brand.muted};padding-top:12px;border-top:1px solid ${brand.border};">
            Spots are limited — complete your payment to guarantee your place.
          </td>
        </tr>
      </table>

      <div style="text-align:center;margin-bottom:28px;">
        ${ctaButton(resumeUrl, "Complete My Registration →")}
      </div>

      ${divider()}
      <p style="margin:0;font-size:12px;color:${brand.muted};text-align:center;">
        This button takes you directly to the payment page. No need to re-fill the form — your details are already saved.
      </p>
    `);

    return sendEmail({
        to,
        subject: `Your registration isn't complete yet — ${eventTitle}`,
        html,
    });
}

// ── 4. Installment Update ─────────────────────────────────────────────────────

interface InstallmentUpdateParams {
    to: string;
    name: string;
    eventTitle: string;
    installmentNumber: number;   // 1, 2, or 3
    totalInstallments: number;   // always 3
    amountPaid: number;
    registrationId: string;
}

export async function sendInstallmentUpdate(params: InstallmentUpdateParams) {
    const { to, name, eventTitle, installmentNumber, totalInstallments, amountPaid, registrationId } = params;
    const isFinal = installmentNumber >= totalInstallments;

    const subject = isFinal
        ? `All payments received — ${eventTitle}`
        : `Payment ${installmentNumber} of ${totalInstallments} received — ${eventTitle}`;

    const remaining = totalInstallments - installmentNumber;
    const remainingText = remaining === 0
        ? "Your registration is now <strong>fully paid</strong>."
        : `You have <strong>${remaining} payment${remaining > 1 ? "s" : ""} remaining</strong>.`;

    const progressDots = Array.from({ length: totalInstallments }, (_, i) => {
        const done = i < installmentNumber;
        return `<td style="padding:0 4px;">
          <div style="width:28px;height:28px;border-radius:50%;background:${done ? brand.navy : brand.border};display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:${done ? brand.gold : brand.muted};">
            ${done ? "✓" : i + 1}
          </div>
        </td>`;
    }).join("");

    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:22px;font-weight:800;color:${brand.navy};">
        ${isFinal ? "All Payments Received!" : `Payment ${installmentNumber} Received`}
      </h2>
      <p style="margin:0 0 24px;color:${brand.muted};font-size:15px;">
        Hi ${name}, your payment of <strong>$${amountPaid.toFixed(2)}</strong> for <strong>${eventTitle}</strong> has been processed.
      </p>

      <!-- Progress indicator -->
      <div style="text-align:center;margin:0 0 28px;">
        <p style="font-size:12px;text-transform:uppercase;letter-spacing:0.5px;color:${brand.muted};margin:0 0 12px;">Payment Progress</p>
        <table cellpadding="0" cellspacing="0" style="margin:0 auto;">
          <tr>${progressDots}</tr>
        </table>
        <p style="font-size:13px;color:${brand.text};margin:12px 0 0;">${remainingText}</p>
      </div>

      ${divider()}

      <!-- Receipt row -->
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:0;margin-bottom:28px;">
        <tr>
          <td style="padding:16px 20px;">
            <p style="margin:0 0 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};">
              Payment ${installmentNumber} Summary
            </p>
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:14px;color:${brand.muted};">Event</td>
                <td style="font-size:14px;font-weight:700;text-align:right;">${eventTitle}</td>
              </tr>
              <tr>
                <td style="font-size:14px;color:${brand.muted};padding-top:6px;">Installment</td>
                <td style="font-size:14px;font-weight:700;text-align:right;padding-top:6px;">${installmentNumber} of ${totalInstallments}</td>
              </tr>
              <tr>
                <td style="font-size:14px;color:${brand.muted};padding-top:6px;">Amount Charged</td>
                <td style="font-size:14px;font-weight:700;text-align:right;padding-top:6px;">$${amountPaid.toFixed(2)}</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>

      ${isFinal
        ? `<p style="margin:0 0 8px;font-size:14px;color:${brand.muted};text-align:center;">
             Your registration is fully confirmed. We look forward to seeing you at the event!
           </p>`
        : `<p style="margin:0 0 8px;font-size:14px;color:${brand.muted};text-align:center;">
             Your next payment will be automatically charged in ~30 days. No action needed.
           </p>`
      }
    `);

    return sendEmail({
        to,
        subject,
        html,
    });
}

export async function sendWeeklyRsvpEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    status: "CONFIRMED" | "WAITLISTED";
    tokensHeld: number;
    startLabel: string;
    /** Personal calendar subscribe URLs (My RSVPs feed). */
    googleCalendarUrl?: string | null;
    appleCalendarUrl?: string | null;
}) {
    const { to, name, eventTitle, status, tokensHeld, startLabel, googleCalendarUrl, appleCalendarUrl } =
        params;
    const statusLabel = status === "CONFIRMED" ? "confirmed" : "waitlisted";
    const eventsUrl = `${SITE_URL()}/member/events`;
    const syncButtons: { href: string; label: string }[] = [];
    if (googleCalendarUrl) syncButtons.push({ href: googleCalendarUrl, label: "Google Calendar" });
    if (appleCalendarUrl) syncButtons.push({ href: appleCalendarUrl, label: "Apple Calendar" });
    syncButtons.push({ href: eventsUrl, label: "View events" });
    const syncNote =
        googleCalendarUrl || appleCalendarUrl
            ? `<p style="margin:0 0 16px;font-size:14px;color:${brand.muted};text-align:center;">
        Subscribe once — all your RSVPs sync, with reminders before each event.
      </p>`
            : "";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">RSVP ${statusLabel}</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${name}</strong>, your RSVP for <strong>${eventTitle}</strong> is ${statusLabel}.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">When</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${startLabel}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Tokens held</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${tokensHeld}</td>
        </tr>
      </table>
      ${syncNote}
      ${ctaButtonRow(syncButtons)}
    `);
    return sendEmail({
        to,
        subject: `RSVP ${statusLabel} — ${eventTitle}`,
        html,
    });
}

export async function sendWeeklyRsvpCancelledEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    startLabel: string;
    tokensRefunded: number;
    cancelledBy?: "member" | "admin" | "event";
}) {
    const { to, name, eventTitle, startLabel, tokensRefunded, cancelledBy } = params;
    const intro =
        cancelledBy === "event"
            ? `Hi <strong style="color:${brand.text};">${name}</strong>, <strong>${eventTitle}</strong> was cancelled, so your RSVP has been released.`
            : cancelledBy === "admin"
              ? `Hi <strong style="color:${brand.text};">${name}</strong>, your RSVP for <strong>${eventTitle}</strong> was cancelled.`
              : `Hi <strong style="color:${brand.text};">${name}</strong>, you cancelled your RSVP for <strong>${eventTitle}</strong>.`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">RSVP cancelled</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        ${intro}
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        ${startLabel ? `<tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">When</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${startLabel}</td>
        </tr>` : ""}
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Tokens returned</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${tokensRefunded}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/events`, "View events")}
    `);
    return sendEmail({
        to,
        subject: `RSVP cancelled — ${eventTitle}`,
        html,
    });
}

export async function sendTokenRequestCreatedEmail(params: {
    to: string;
    name: string;
    amount: number;
    reason: string;
}) {
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Token request</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, Super Admin requested <strong>${params.amount}</strong> token${params.amount === 1 ? "" : "s"} from your wallet. Your account is frozen for RSVPs, transfers, and extra token purchases until this is paid.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Tokens due</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.amount}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Reason</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.reason}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "Pay in My Wallet")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Action required — pay ${params.amount} token${params.amount === 1 ? "" : "s"}`,
        html,
    });
}

export async function sendTokenRequestPaidEmail(params: {
    to: string;
    name: string;
    amount: number;
    reason: string;
    balanceAfter: number;
}) {
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Token request paid</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, ${params.amount} token${params.amount === 1 ? "" : "s"} were deducted for: <strong>${params.reason}</strong>.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.balanceAfter}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Token request paid — ${params.amount} token${params.amount === 1 ? "" : "s"}`,
        html,
    });
}

export async function sendTokenRequestCancelledEmail(params: {
    to: string;
    name: string;
    amount: number;
    reason: string;
}) {
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Token request cancelled</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, Super Admin cancelled the request for <strong>${params.amount}</strong> token${params.amount === 1 ? "" : "s"} (${params.reason}). Your wallet is no longer frozen for that request.
      </p>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);
    return sendEmail({
        to: params.to,
        subject: "Token request cancelled",
        html,
    });
}

export async function sendWaitlistPromotedEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    startLabel: string;
    eventId?: string;
}) {
    const eventHref = params.eventId
        ? `${SITE_URL()}/member/events/${params.eventId}#rsvp`
        : `${SITE_URL()}/member/events`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">You're in</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, a spot opened for <strong>${params.eventTitle}</strong>. You have been promoted from the waitlist.
      </p>
      <p style="text-align:center;font-size:14px;color:${brand.muted};">${params.startLabel}</p>
      ${ctaButton(eventHref, "View event")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Waitlist promotion — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyEventMovedEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    startLabel: string;
    eventId?: string;
}) {
    const eventHref = params.eventId
        ? `${SITE_URL()}/member/events/${params.eventId}#rsvp`
        : `${SITE_URL()}/member/events`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Event updated</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, <strong>${params.eventTitle}</strong> has a new date or time.
      </p>
      <p style="text-align:center;font-size:14px;color:${brand.muted};">${params.startLabel}</p>
      ${ctaButton(eventHref, "View event")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Schedule change — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyEventUpdatedEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    eventId: string;
    changes: { label: string; from: string; to: string; emphasize?: boolean; unchanged?: boolean }[];
    needsTokenAuth?: boolean;
    newTokenHold?: number | null;
    previousTokenHold?: number | null;
}) {
    const row = (c: { label: string; from: string; to: string; emphasize?: boolean; unchanged?: boolean }) => {
      const changed = !c.unchanged && c.from !== c.to;
      const highlight = Boolean(c.emphasize && changed);
      const value = changed
        ? `<span style="text-decoration:line-through;color:${brand.muted};">${c.from}</span>
            <span style="margin:0 8px;color:${brand.goldDark};">→</span>
            <strong>${c.to}</strong>`
        : `<strong>${c.to}</strong>`;
      return `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid ${brand.border};${highlight ? `background:#fff8d6;` : ""}">
          <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:${highlight ? brand.navy : brand.muted};">${c.label}${c.unchanged ? " (unchanged)" : ""}</div>
          <div style="margin-top:4px;font-size:15px;color:${brand.text};">
            ${value}
          </div>
        </td>
      </tr>`;
    };
    const timeOrder = ["Start time", "End time"];
    const ordered = [...params.changes].sort((a, b) => {
      const ai = timeOrder.indexOf(a.label);
      const bi = timeOrder.indexOf(b.label);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return 0;
    });
    const authBlock = params.needsTokenAuth
        ? `<div style="margin:20px 0;padding:16px;border:2px solid ${brand.gold};border-radius:10px;background:#fff8d6;text-align:center;">
            <p style="margin:0 0 8px;font-size:16px;font-weight:800;color:${brand.navy};">Action required: extra token hold</p>
            <p style="margin:0 0 12px;font-size:14px;color:${brand.text};">
              The hold increased from <strong>${params.previousTokenHold ?? "—"}</strong> to <strong>${params.newTokenHold ?? "—"}</strong> tokens.
              You must authorize this on the event page even if your wallet already covers it. If you do not authorize before the event starts, your RSVP will be cancelled and the original hold refunded.
            </p>
          </div>`
        : "";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Event update</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, details changed for <strong>${params.eventTitle}</strong>.
      </p>
      ${authBlock}
      <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${brand.border};border-radius:10px;overflow:hidden;margin:0 0 20px;">
        ${ordered.map(row).join("")}
      </table>
      ${ctaButton(
          `${SITE_URL()}/member/events/${params.eventId}#rsvp`,
          params.needsTokenAuth ? "Authorize or cancel RSVP" : "View event"
      )}
    `);
    return sendEmail({
        to: params.to,
        subject: params.needsTokenAuth
            ? `Action required — extra tokens for ${params.eventTitle}`
            : `Event update — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyRsvpOpenedEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    startLabel: string;
    locationLabel: string;
    /** e.g. "14 tokens" or "14 tokens (final may be as low as 8)" */
    costLabel: string;
    sportId: string;
    rsvpUrlPath: string;
    wave: "A" | "B";
}) {
    const escapeHtml = (raw: string): string =>
        raw
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    const headline =
        params.wave === "A" ? "RSVP is open" : "Spots still open";
    const blurb =
        params.wave === "A"
            ? `RSVP just opened for <strong style="color:${brand.text};">${escapeHtml(params.eventTitle)}</strong>. Grab your spot now.`
            : `There are still spots for <strong style="color:${brand.text};">${escapeHtml(params.eventTitle)}</strong>. RSVP if you can make it.`;
    const rsvpUrl = `${SITE_URL()}${params.rsvpUrlPath.startsWith("/") ? params.rsvpUrlPath : `/${params.rsvpUrlPath}`}`;
    const detailRow = (label: string, value: string) => `
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;vertical-align:top;">${escapeHtml(label)}</td>
          <td style="font-size:14px;font-weight:700;text-align:right;color:${brand.text};">${escapeHtml(value || "—")}</td>
        </tr>`;
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">${headline}</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeHtml(params.name)}</strong>, ${blurb}
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        ${detailRow("When", params.startLabel)}
        ${detailRow("Where", params.locationLabel)}
        ${detailRow("Cost", params.costLabel)}
      </table>
      ${ctaButtonRow([
          { href: rsvpUrl, label: "RSVP now" },
          { href: `${SITE_URL()}/member/profile#sports`, label: "Manage alerts" },
      ])}
    `);
    return sendEmail({
        to: params.to,
        subject: `${headline} — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyBelowMinAdminEmail(params: {
    to: string;
    eventTitle: string;
    confirmed: number;
    minCapacity: number;
    eventId: string;
}) {
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Below minimum capacity</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        RSVP closed for <strong>${params.eventTitle}</strong> with ${params.confirmed} confirmed (minimum ${params.minCapacity}). Cancel or run it from admin.
      </p>
      ${ctaButton(`${SITE_URL()}/admin/events/${params.eventId}`, "Review occurrence")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Below min capacity — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyOverdueDigestEmail(params: {
    to: string;
    items: Array<{ eventId: string; title: string; whenLabel: string }>;
}) {
    const rows = params.items
        .map(
            (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid ${brand.border};">
          <p style="margin:0 0 4px;font-size:15px;font-weight:700;color:${brand.text};">${item.title}</p>
          <p style="margin:0 0 8px;font-size:13px;color:${brand.muted};">${item.whenLabel}</p>
          <a href="${SITE_URL()}/admin/events/${item.eventId}/manage" style="font-size:13px;font-weight:700;color:${brand.navy};">Manage occurrence →</a>
        </td>
      </tr>`
        )
        .join("");
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Overdue weekly events</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        ${params.items.length} published weekly occurrence${params.items.length === 1 ? "" : "s"} still need finalize or cancel. Token holds stay locked until you act.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">${rows}</table>
      ${ctaButton(`${SITE_URL()}/admin/events`, "Open Manage Events")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Overdue weekly events (${params.items.length})`,
        html,
    });
}

export async function sendWeeklySettleEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    tokensHeld: number;
    tokensFinal: number;
    refunded: number;
    balanceAfter: number;
}) {
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Tokens settled</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${params.name}</strong>, final tokens for <strong>${params.eventTitle}</strong> have been applied.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Held</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.tokensHeld}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Final</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.tokensFinal}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Refunded</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.refunded}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">New balance</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${params.balanceAfter}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/member/wallet`, "View wallet")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Token settle — ${params.eventTitle}`,
        html,
    });
}

export async function sendWeeklyTeamsAnnouncedEmail(params: {
    to: string;
    name: string;
    eventTitle: string;
    eventId: string;
    startLabel: string;
    yourTeam: string;
    yourTeamColor?: string | null;
    roster: { name: string; color: string; captainName?: string | null; members: string[] }[];
}) {
    const escapeHtml = (s: string): string =>
        s
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/\"/g, "&quot;")
            .replace(/'/g, "&#39;");

    const rosterHtml = params.roster
        .map((team) => {
            const isYourTeam = team.name === params.yourTeam;
            const count = team.members.length;
            const countLabel = count === 1 ? "1 player" : `${count} players`;
            const captainName =
                typeof team.captainName === "string" && team.captainName.trim() ? team.captainName.trim() : null;
            const memberRows = count
                ? team.members
                      .map((member) => {
                          const isYou = member === params.name;
                          const isCaptain = Boolean(captainName && member === captainName);
                          return `
              <tr>
                <td style="padding:8px 0;border-top:1px solid ${brand.border};font-size:14px;color:${isYou ? brand.navy : brand.text};font-weight:${isYou ? 700 : 500};">
                  ${escapeHtml(member)}${
                      isCaptain
                          ? ` <span style="display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;background:${brand.gold};color:${brand.navyDark};font-size:10px;font-weight:800;vertical-align:middle;-webkit-text-fill-color:${brand.navyDark};">Captain</span>`
                          : ""
                  }${isYou ? ` <span style="font-size:11px;font-weight:700;color:${brand.muted};">(you)</span>` : ""}
                </td>
              </tr>`;
                      })
                      .join("")
                : `
              <tr>
                <td style="padding:8px 0;border-top:1px solid ${brand.border};font-size:13px;color:${brand.muted};">No one yet</td>
              </tr>`;

            return `
        <tr>
          <td style="padding-bottom:12px;">
            <table width="100%" cellpadding="0" cellspacing="0"
              style="background:${brand.white};border:1px solid ${brand.border};border-left:4px solid ${team.color};border-radius:8px;">
              <tr>
                <td style="padding:14px 16px 10px;">
                  <table width="100%" cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="font-size:15px;font-weight:800;color:${brand.navy};vertical-align:middle;">
                        <span style="display:inline-block;width:10px;height:10px;border-radius:999px;background:${team.color};margin-right:8px;vertical-align:middle;"></span>
                        ${escapeHtml(team.name)}
                        ${
                          isYourTeam
                            ? `<span class="email-gold-label" style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:${brand.gold};color:${brand.navyDark};font-size:11px;font-weight:800;vertical-align:middle;-webkit-text-fill-color:${brand.navyDark};">Your team</span>`
                            : ""
                        }
                      </td>
                      <td style="font-size:12px;color:${brand.muted};text-align:right;vertical-align:middle;white-space:nowrap;">${countLabel}</td>
                    </tr>
                  </table>
                  <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">
                    ${memberRows}
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
        })
        .join("");
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Teams are set</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeHtml(params.name)}</strong>, here are the current teams for <strong>${escapeHtml(params.eventTitle)}</strong>.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:24px;">
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">When</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${escapeHtml(params.startLabel)}</td>
        </tr>
        <tr>
          <td style="font-size:14px;color:${brand.muted};padding:6px 0;">Your team</td>
          <td style="font-size:14px;font-weight:700;text-align:right;">${escapeHtml(params.yourTeam)}</td>
        </tr>
      </table>
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:24px;">${rosterHtml}</table>
      ${ctaButton(`${SITE_URL()}/member/events/${params.eventId}#teams`, "View teams")}
    `);
    return sendEmail({
        to: params.to,
        subject: `Teams announced — ${params.eventTitle}`,
        html,
    });
}

// -- Shop merch order emails --------------------------------------------------

function escapeShopHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export type ShopEmailLine = {
    name: string;
    size: string;
    color?: string | null;
    qty: number;
    unitAmount: number;
    customizationLabel?: string | null;
};

function shopLinesTable(lines: ShopEmailLine[]): string {
    const rows = lines
        .map((l) => {
            const opts = (l.color ?? "").trim()
                ? `${escapeShopHtml(l.size)} / ${escapeShopHtml(l.color!.trim())}`
                : escapeShopHtml(l.size);
            const custom = (l.customizationLabel ?? "").trim()
                ? `<div style="font-size:12px;color:${brand.muted};">${escapeShopHtml(l.customizationLabel!.trim())}</div>`
                : "";
            return `<tr>
          <td style="font-size:14px;color:${brand.text};padding:8px 0;border-bottom:1px solid ${brand.border};vertical-align:top;">
            ${l.qty}&times; ${escapeShopHtml(l.name)}
            <div style="font-size:12px;color:${brand.muted};">${opts}</div>
            ${custom}
          </td>
          <td style="font-size:14px;font-weight:700;text-align:right;padding:8px 0;border-bottom:1px solid ${brand.border};vertical-align:top;">
            $${(l.unitAmount * l.qty).toFixed(2)}
          </td>
        </tr>`;
        })
        .join("");
    return `<table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">${rows}</table>`;
}

type ShopOrderEmailBase = {
    to: string;
    name: string;
    orderId: string;
    total: number;
    lines: ShopEmailLine[];
    seasonTitle?: string | null;
    fulfillmentInstructions?: string | null;
};

export async function sendShopOrderPlacedEmail(
    params: ShopOrderEmailBase
) {
    const { to, name, orderId, total, lines, seasonTitle } = params;
    const title = seasonTitle?.trim() || "Shop order";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Order received</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeShopHtml(name)}</strong>, we placed a hold on your card. You will not be charged until we confirm the order.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:20px;">
        <tr>
          <td style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;" colspan="2">
            ${escapeShopHtml(title)}
          </td>
        </tr>
        ${shopLinesTable(lines)}
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:12px 0 0;">Authorized amount</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:12px 0 0;">
            $${total.toFixed(2)}
          </td>
        </tr>
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Order ID</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${escapeShopHtml(orderId)}</td>
        </tr>
      </table>
      <p style="margin:0;font-size:14px;color:${brand.muted};text-align:center;">
        We will email you again when the order is confirmed and your card is charged, or if anything changes.
      </p>
    `);
    return sendEmail({
        to,
        subject: `Order received — ${title}`,
        html,
    });
}

export async function sendShopOrderConfirmedEmail(
    params: ShopOrderEmailBase & { charged?: boolean }
) {
    const { to, name, orderId, total, lines, seasonTitle, fulfillmentInstructions, charged = true } = params;
    const title = seasonTitle?.trim() || "Shop order";
    const fulfill = (fulfillmentInstructions ?? "").trim();
    const html = baseLayout(`
      <table cellpadding="0" cellspacing="0" style="margin:0 auto 24px;">
        <tr>
          <td width="80" height="80" align="center" valign="middle"
            style="width:80px;height:80px;background:#dcfce7;border-radius:50%;">
            <img src="https://em-content.zobj.net/source/google/387/check-mark-button_2705.png"
              alt="?" width="40" height="40"
              style="display:block;width:40px;height:40px;" />
          </td>
        </tr>
      </table>
      <h2 style="margin:0 0 6px;font-size:26px;font-weight:800;color:${brand.navy};text-align:center;">Order confirmed</h2>
      <p style="margin:0 0 28px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeShopHtml(name)}</strong>, ${
          charged
              ? "your payment went through and your merch order is confirmed."
              : "your merch order is confirmed."
      }
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:20px;">
        <tr>
          <td style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;" colspan="2">
            ${escapeShopHtml(title)}
          </td>
        </tr>
        ${shopLinesTable(lines)}
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:12px 0 0;">${charged ? "Amount paid" : "Total"}</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:12px 0 0;">
            $${total.toFixed(2)}
          </td>
        </tr>
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Order ID</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${escapeShopHtml(orderId)}</td>
        </tr>
      </table>
      ${
          fulfill
              ? `<p style="margin:0 0 20px;font-size:14px;color:${brand.text};">${escapeShopHtml(fulfill)}</p>`
              : `<p style="margin:0 0 20px;font-size:14px;color:${brand.muted};text-align:center;">We will follow up with pickup details.</p>`
      }
      ${ctaButton(`${SITE_URL()}/shop`, "Back to shop")}
      <p style="margin:24px 0 0;font-size:12px;color:${brand.muted};text-align:center;">
        A Stripe receipt may also be sent by our payment processor.
      </p>
    `);
    return sendEmail({
        to,
        subject: `Order confirmed — ${title}`,
        html,
    });
}

export async function sendShopOrderCaptureFailedEmail(
    params: ShopOrderEmailBase & { reason: string; repayUrl: string }
) {
    const { to, name, orderId, total, lines, seasonTitle, reason, repayUrl } = params;
    const title = seasonTitle?.trim() || "Shop order";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">We couldn&apos;t charge your card</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeShopHtml(name)}</strong>, your order was approved but the charge did not go through. The previous card hold was released.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:20px;">
        <tr>
          <td style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;" colspan="2">
            ${escapeShopHtml(title)}
          </td>
        </tr>
        ${shopLinesTable(lines)}
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:12px 0 0;">Amount due</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:12px 0 0;">
            $${total.toFixed(2)}
          </td>
        </tr>
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Reason</td>
          <td style="font-size:13px;font-weight:700;text-align:right;padding-top:8px;">${escapeShopHtml(reason)}</td>
        </tr>
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Order ID</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${escapeShopHtml(orderId)}</td>
        </tr>
      </table>
      <p style="margin:0 0 24px;font-size:14px;color:${brand.muted};text-align:center;">
        Use a different card or fix your payment method, then complete payment below to keep this order.
      </p>
      ${ctaButton(repayUrl, "Pay again")}
    `);
    return sendEmail({
        to,
        subject: `Payment failed — ${title}`,
        html,
    });
}

export async function sendShopOrderReleasedEmail(
    params: ShopOrderEmailBase & { reason?: string | null }
) {
    const { to, name, orderId, total, lines, seasonTitle, reason } = params;
    const title = seasonTitle?.trim() || "Shop order";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Order cancelled</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeShopHtml(name)}</strong>, your shop order was cancelled. No charge was made${reason ? "" : " and any card hold was released"}.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:20px;">
        <tr>
          <td style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;" colspan="2">
            ${escapeShopHtml(title)}
          </td>
        </tr>
        ${shopLinesTable(lines)}
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:12px 0 0;">Amount (not charged)</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:12px 0 0;">
            $${total.toFixed(2)}
          </td>
        </tr>
        ${
            reason
                ? `<tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Reason</td>
          <td style="font-size:13px;font-weight:700;text-align:right;padding-top:8px;">${escapeShopHtml(reason)}</td>
        </tr>`
                : ""
        }
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Order ID</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${escapeShopHtml(orderId)}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/shop`, "Browse shop")}
    `);
    return sendEmail({
        to,
        subject: `Order cancelled — ${title}`,
        html,
    });
}

export async function sendShopOrderRefundedEmail(params: ShopOrderEmailBase) {
    const { to, name, orderId, total, lines, seasonTitle } = params;
    const title = seasonTitle?.trim() || "Shop order";
    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">Refund processed</h2>
      <p style="margin:0 0 20px;font-size:16px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeShopHtml(name)}</strong>, we refunded your shop order. Funds typically return to your card in a few business days.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0"
        style="background:${brand.offWhite};border:1px solid ${brand.border};border-radius:8px;padding:20px;margin-bottom:20px;">
        <tr>
          <td style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:${brand.muted};padding-bottom:10px;" colspan="2">
            ${escapeShopHtml(title)}
          </td>
        </tr>
        ${shopLinesTable(lines)}
        <tr>
          <td style="font-size:15px;color:${brand.muted};padding:12px 0 0;">Amount refunded</td>
          <td style="font-size:22px;font-weight:900;color:${brand.navy};text-align:right;padding:12px 0 0;">
            $${total.toFixed(2)}
          </td>
        </tr>
        <tr>
          <td style="font-size:13px;color:${brand.muted};padding-top:8px;">Order ID</td>
          <td style="font-size:13px;font-family:monospace;text-align:right;padding-top:8px;">${escapeShopHtml(orderId)}</td>
        </tr>
      </table>
      ${ctaButton(`${SITE_URL()}/shop`, "Back to shop")}
    `);
    return sendEmail({
        to,
        subject: `Refund processed — ${title}`,
        html,
    });
}

export async function sendSuperAdminDailyDigestEmail(params: {
    to: string;
    name: string;
    summary: {
        dateKey: string;
        dateLabel: string;
        needsAttention: string[];
        newMembers: Array<{ name: string; email: string; itsNumber: string }>;
        weekly: { items: string[] };
        featured: { items: string[] };
        tokens: { items: string[] };
        shop: { items: string[] };
        billing: { items: string[] };
        adminActivity: { items: string[] };
    };
}) {
    const s = params.summary;
    const escapeHtml = (raw: string): string =>
        raw
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    const bullet = "&bull;";
    const line = (text: string) =>
        `<p style="margin:0 0 6px;font-size:14px;color:${brand.text};line-height:1.45;">${text}</p>`;
    const itemsBody = (items: string[], empty: string) =>
        items.length === 0
            ? line(empty)
            : items.map((t) => line(`${bullet} ${escapeHtml(t)}`)).join("");
    const section = (title: string, body: string) => `
      <div style="margin:0 0 22px;">
        <h3 style="margin:0 0 10px;font-size:15px;font-weight:800;color:${brand.navy};text-transform:uppercase;letter-spacing:0.4px;">${title}</h3>
        ${body}
      </div>`;

    const needsBody = itemsBody(s.needsAttention, "No urgent items.");

    const membersBody =
        s.newMembers.length === 0
            ? line("No new members.")
            : s.newMembers
                  .map((m) =>
                      line(
                          `${bullet} ${escapeHtml(m.name)} &mdash; ${escapeHtml(m.email || "(no email)")} &mdash; ITS# ${escapeHtml(m.itsNumber)}`
                      )
                  )
                  .join("");

    const weeklyBody = itemsBody(s.weekly.items, "No weekly RSVP or occurrence activity.");
    const featuredBody = itemsBody(s.featured.items, "No featured/tournament registration activity.");
    const tokensBody = itemsBody(s.tokens.items, "No token activity.");
    const shopBody = itemsBody(s.shop.items, "No shop activity.");
    const billingBody = itemsBody(s.billing.items, "No billing freezes or updates.");
    const adminBody = itemsBody(s.adminActivity.items, "No admin audit activity.");

    const html = baseLayout(`
      <h2 style="margin:0 0 6px;font-size:24px;font-weight:800;color:${brand.navy};text-align:center;">BSC daily summary</h2>
      <p style="margin:0 0 8px;font-size:15px;color:${brand.muted};text-align:center;">
        Hi <strong style="color:${brand.text};">${escapeHtml(params.name)}</strong>
      </p>
      <p style="margin:0 0 28px;font-size:14px;color:${brand.muted};text-align:center;">
        ${escapeHtml(s.dateLabel)} (America/Chicago)
      </p>
      ${section("Needs attention", needsBody)}
      ${divider()}
      ${section(`New members (${s.newMembers.length})`, membersBody)}
      ${divider()}
      ${section(`Weekly events (${s.weekly.items.filter((i) => !i.startsWith("…")).length})`, weeklyBody)}
      ${divider()}
      ${section(`Featured / tournament (${s.featured.items.filter((i) => !i.startsWith("…")).length})`, featuredBody)}
      ${divider()}
      ${section(`Tokens &amp; wallet (${s.tokens.items.filter((i) => !i.startsWith("…")).length})`, tokensBody)}
      ${divider()}
      ${section(`Shop (${s.shop.items.filter((i) => !i.startsWith("…")).length})`, shopBody)}
      ${divider()}
      ${section(`Billing (${s.billing.items.filter((i) => !i.startsWith("…")).length})`, billingBody)}
      ${divider()}
      ${section(`Admin activity (${s.adminActivity.items.filter((i) => !i.startsWith("…")).length})`, adminBody)}
      ${ctaButtonRow([
          { href: `${SITE_URL()}/super-admin`, label: "Super Admin" },
          { href: `${SITE_URL()}/admin/events`, label: "Manage Events" },
      ])}
    `);

    return sendEmail({
        to: params.to,
        subject: `BSC daily summary — ${s.dateLabel}`,
        html,
    });
}
