export type RecoveryKind = "reset" | "reset_all" | "delete" | "delete_all" | "playoffs";
export type RecoveryEntry = {
  id: string;
  kind: RecoveryKind;
  summary: string;
  matches: string[];
  playCount: number;
  removedBy: string;
  removedAt: string;
};

