import { z } from "zod";
import { ALL_KEYS, type Fields } from "../submissions/fields.js";

/** How a canonical value is written into one insurer's quote form. */
export const FORMATS = ["as_is", "upper", "dd/mm/yyyy", "dd-mm-yyyy", "yyyy-mm-dd", "rupees", "lakh", "yes_no", "Y_N"] as const;

export const MappingField = z.object({
  /** The insurer form's field name or label, exactly as the portal expects it. */
  target: z.string().trim().min(1).max(100),
  field: z.enum(ALL_KEYS as [string, ...string[]]),
  format: z.enum(FORMATS).default("as_is"),
  required: z.boolean().default(false),
});
export type MappingField = z.infer<typeof MappingField>;

function format(v: string, f: MappingField["format"]): string {
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  switch (f) {
    case "upper":
      return v.toUpperCase();
    case "dd/mm/yyyy":
      return ymd ? `${ymd[3]}/${ymd[2]}/${ymd[1]}` : v;
    case "dd-mm-yyyy":
      return ymd ? `${ymd[3]}-${ymd[2]}-${ymd[1]}` : v;
    case "yyyy-mm-dd":
      return v;
    case "rupees":
      return /^\d+$/.test(v) ? Number(v).toLocaleString("en-IN") : v;
    case "lakh":
      return /^\d+$/.test(v) ? String(Number(v) / 1e5) : v;
    case "yes_no":
      return /^\d+$/.test(v) ? (Number(v) > 0 ? "Yes" : "No") : v;
    case "Y_N":
      return /^\d+$/.test(v) ? (Number(v) > 0 ? "Y" : "N") : v;
    default:
      return v;
  }
}

/** The values to type into one insurer's form, in the insurer's order, and the required targets still empty. */
export function prefill(mapping: MappingField[], fields: Fields): { values: { target: string; value: string }[]; missing: string[] } {
  const values: { target: string; value: string }[] = [];
  const missing: string[] = [];
  for (const m of mapping) {
    const v = fields[m.field] ?? null;
    if (v === null) {
      if (m.required) missing.push(m.target);
      continue;
    }
    values.push({ target: m.target, value: format(v, m.format) });
  }
  return { values, missing };
}
