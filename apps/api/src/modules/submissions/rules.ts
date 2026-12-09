import { ALL_KEYS, FIELDS, LINES, normalize, type Fields, type Line } from "./fields.js";

export interface Extraction {
  line: Line | null;
  fields: Fields;
  /** The line of text each value was read from, shown next to it on the review screen. */
  sources: Record<string, string>;
}

const MOTOR = /\b(vehicle|car|registration|reg\.? no|idv|ncb|make|model|fuel|chassis|engine no)\b/gi;
const REG_NO = /\b[A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{0,3}[\s-]?\d{4}\b/;
const FIRE = /\b(fire|occupancy|sum insured|stock|building|plant and machinery|premises|godown|factory)\b/gi;

/** Picks the line from keywords (a registration number counts for motor), or null when the text gives no signal. */
export function detectLine(text: string): Line | null {
  const motor = (text.match(MOTOR)?.length ?? 0) + (REG_NO.test(text) ? 2 : 0);
  const fire = text.match(FIRE)?.length ?? 0;
  if (motor === 0 && fire === 0) return null;
  return motor >= fire ? "motor" : "sme_fire";
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The fallback extractor, used without a model key or when the model fails for good: reads "Label: value" lines
 * using each field's known aliases (longest first, so "policy expiry date" wins over "expiry"), then finds a
 * registration number, mobile, email and pincode anywhere in the text. It never guesses: what it can't read is null.
 */
export function extractByRules(text: string, lineHint: Line | null = null): Extraction {
  const line = lineHint ?? detectLine(text);
  const defs = line ? FIELDS[line] : FIELDS.motor.filter((d) => ["insuredName", "mobile", "email", "pincode"].includes(d.key));
  const fields: Fields = {};
  const sources: Record<string, string> = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const labelled = defs.flatMap((d) => d.aliases.map((a) => ({ key: d.key, alias: a }))).sort((a, b) => b.alias.length - a.alias.length);
  for (const l of lines) {
    for (const { key, alias } of labelled) {
      if (fields[key]) continue;
      const m = new RegExp(`^[-*•\\s]*${esc(alias)}\\s*(?:\\(.*?\\))?\\s*[:=\\-–]\\s*(.+)$`, "i").exec(l);
      if (m) {
        fields[key] = normalize(key, m[1]!);
        sources[key] = l;
        break;
      }
    }
  }
  const find = (key: string, re: RegExp) => {
    if (fields[key] || !defs.some((d) => d.key === key)) return;
    for (const l of lines) {
      const m = re.exec(l);
      if (m) {
        fields[key] = normalize(key, m[0]);
        sources[key] = l;
        return;
      }
    }
  };
  find("registrationNumber", REG_NO);
  find("email", /[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}/i);
  find("mobile", /(?:\+91[\s-]?|\b0)?[6-9]\d{4}[\s-]?\d{5}\b/);
  find("pincode", /\b[1-9]\d{2}\s?\d{3}\b/);
  for (const k of ALL_KEYS) if (defs.some((d) => d.key === k) && !(k in fields)) fields[k] = null;
  return { line, fields, sources };
}

export const isLine = (v: unknown): v is Line => typeof v === "string" && (LINES as readonly string[]).includes(v);
