import type { DocumentReference, DocumentSnapshot, Transaction } from "firebase-admin/firestore";

export const CAPTURE_ACTION_ID = /^[A-Za-z0-9_-]{8,80}$/;

export function parseCaptureActionId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return CAPTURE_ACTION_ID.test(id) ? id : null;
}

export function captureActionRef(matchRef: DocumentReference, actionId: string) {
  return matchRef.collection("captureActions").doc(actionId);
}

export function replayedCaptureResult(snap: DocumentSnapshot | null): Record<string, unknown> | null {
  if (!snap?.exists) return null;
  const result = snap.data()?.result;
  return result && typeof result === "object" ? (result as Record<string, unknown>) : null;
}

export function storeCaptureAction(
  t: Transaction,
  actionRef: DocumentReference | null,
  result: Record<string, unknown>,
  meta: { kind: string; teamKey: string; createdAt: unknown }
) {
  if (!actionRef) return;
  t.set(actionRef, { ...meta, result });
}
