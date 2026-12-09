export const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Status words as people say them: sme_fire becomes "sme fire". */
export const label = (s: string) => s.replaceAll("_", " ");

export const LINE_LABELS: Record<string, string> = { motor: "Motor (private car)", sme_fire: "SME fire" };

export const kb = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Share of extracted values a reviewer kept unchanged. */
export const kept = (read: number, corrected: number) => (read ? `${Math.round(((read - corrected) / read) * 100)}%` : "—");
