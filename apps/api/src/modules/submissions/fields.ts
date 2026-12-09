/**
 * The canonical submission fields for the two lines brokers place most: private car motor and SME fire. Values are
 * kept as normalised strings (dates ISO, money in whole rupees, registration numbers without spaces) so the review
 * screen, validation and every insurer mapping work from one shape.
 */
export const LINES = ["motor", "sme_fire"] as const;
export type Line = (typeof LINES)[number];
export type Kind = "text" | "mobile" | "email" | "pincode" | "registration" | "year" | "date" | "rupees" | "ncb" | "count" | "fuel";

export interface FieldDef {
  key: string;
  label: string;
  kind: Kind;
  required: boolean;
  /** Labels brokers and customers write before the value, lower-cased, for the rule extractor. */
  aliases: string[];
}

const f = (key: string, label: string, kind: Kind, required: boolean, aliases: string[]): FieldDef => ({
  key,
  label,
  kind,
  required,
  aliases,
});

const COMMON: FieldDef[] = [
  f("insuredName", "Insured name", "text", true, [
    "insured name",
    "name of insured",
    "proposer name",
    "proposer",
    "customer name",
    "client name",
    "insured",
  ]),
  f("mobile", "Mobile", "mobile", true, ["mobile", "mobile no", "mobile number", "phone", "contact no", "contact number"]),
  f("email", "Email", "email", false, ["email", "email id", "e-mail"]),
  f("pincode", "Pincode", "pincode", true, ["pincode", "pin code", "pin"]),
  f("previousInsurer", "Previous insurer", "text", false, ["previous insurer", "existing insurer", "current insurer", "prev insurer"]),
  f("previousPolicyExpiry", "Previous policy expiry", "date", false, [
    "previous policy expiry",
    "policy expiry",
    "expiry date",
    "policy expiry date",
    "expiry",
    "renewal date",
  ]),
];

export const FIELDS: Record<Line, FieldDef[]> = {
  motor: [
    ...COMMON,
    f("registrationNumber", "Registration number", "registration", true, [
      "registration number",
      "registration no",
      "reg no",
      "reg. no",
      "vehicle no",
      "vehicle number",
      "regn no",
    ]),
    f("make", "Make", "text", true, ["make", "manufacturer", "vehicle make"]),
    f("model", "Model", "text", true, ["model", "vehicle model"]),
    f("variant", "Variant", "text", false, ["variant"]),
    f("manufactureYear", "Year of manufacture", "year", true, ["year of manufacture", "mfg year", "manufacturing year", "year"]),
    f("fuelType", "Fuel", "fuel", false, ["fuel", "fuel type"]),
    f("idv", "IDV (₹)", "rupees", false, ["idv", "insured declared value"]),
    f("ncbPercent", "NCB %", "ncb", false, ["ncb", "no claim bonus", "ncb %", "ncb percent"]),
    f("claimsLastYear", "Claims last year", "count", false, ["claims last year", "claims in last year", "claim last year", "claims"]),
  ],
  sme_fire: [
    ...COMMON,
    f("occupancy", "Occupancy", "text", true, ["occupancy", "nature of business", "business type", "occupancy type"]),
    f("riskAddress", "Risk address", "text", true, ["risk address", "risk location", "location of risk", "premises address", "address"]),
    f("sumInsuredBuilding", "Sum insured: building (₹)", "rupees", false, [
      "sum insured building",
      "building si",
      "building sum insured",
      "building",
    ]),
    f("sumInsuredContents", "Sum insured: plant and contents (₹)", "rupees", false, [
      "sum insured contents",
      "contents si",
      "plant and machinery",
      "contents",
      "furniture and fixtures",
    ]),
    f("sumInsuredStock", "Sum insured: stock (₹)", "rupees", false, ["sum insured stock", "stock si", "stock"]),
    f("claimsLast3Years", "Claims in last 3 years", "count", false, [
      "claims in last 3 years",
      "claims last 3 years",
      "claim history",
      "claims",
    ]),
  ],
};

export const fieldsFor = (line: Line) => FIELDS[line];
export const ALL_KEYS = [...new Set(LINES.flatMap((l) => FIELDS[l].map((d) => d.key)))];
const DEF = new Map(LINES.flatMap((l) => FIELDS[l].map((d) => [d.key, d] as const)));
export const defFor = (key: string) => DEF.get(key);

export type Fields = Record<string, string | null>;
export interface Issue {
  field: string;
  message: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

function isoDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Indian formats: 12/03/2027, 12-03-27, 12 Mar 2027, 2027-03-12. Day comes first, as on every Indian policy. */
export function parseDate(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (m) return isoDate(m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3})[a-z]*,?[\s-]+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[2]!)) return isoDate(Number(m[3]), MONTHS.indexOf(m[2]!) + 1, Number(m[1]));
  return null;
}

/** "₹5,40,000", "Rs. 5.4 lakh", "1.2 cr", "540000/-" to whole rupees. */
export function parseRupees(raw: string): number | null {
  const s = raw
    .toLowerCase()
    .replace(/,/g, "")
    .replace(/rs\.?|inr|₹|\/-/g, " ")
    .trim();
  const m = /^(\d+(?:\.\d+)?)\s*(lakhs?|lacs?|l|crores?|cr|k)?$/.exec(s.replace(/\s+/g, " "));
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "";
  const mult = /^(lakh|lac|l)/.test(unit) ? 1e5 : /^(crore|cr)/.test(unit) ? 1e7 : unit === "k" ? 1e3 : 1;
  return Math.round(n * mult);
}

const FUELS: Record<string, string> = {
  petrol: "Petrol",
  diesel: "Diesel",
  cng: "CNG",
  lpg: "LPG",
  electric: "Electric",
  ev: "Electric",
  hybrid: "Hybrid",
};
export const NCB_SLABS = [0, 20, 25, 35, 45, 50];

/** Puts a raw value in canonical form. Anything that can't be read is kept as typed, and validation reports it. */
export function normalize(key: string, raw: string | null): string | null {
  if (raw === null) return null;
  const v = raw.replace(/\s+/g, " ").trim();
  if (!v) return null;
  switch (defFor(key)?.kind) {
    case "mobile": {
      const digits = v.replace(/\D/g, "");
      const ten =
        digits.length === 12 && digits.startsWith("91")
          ? digits.slice(2)
          : digits.length === 11 && digits.startsWith("0")
            ? digits.slice(1)
            : digits;
      return ten.length === 10 ? ten : v;
    }
    case "email":
      return v.toLowerCase();
    case "pincode":
      return v.replace(/\s/g, "");
    case "registration":
      return v.toUpperCase().replace(/[\s.-]/g, "");
    case "date":
      return parseDate(v) ?? v;
    case "rupees":
      return String(parseRupees(v) ?? v);
    case "ncb":
      return v.replace(/\s*%$/, "");
    case "fuel":
      return FUELS[v.toLowerCase()] ?? v;
    case "count":
      return /^(nil|none|no|zero)$/i.test(v) ? "0" : v;
    default:
      return v;
  }
}

const REG = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$|^\d{2}BH\d{4}[A-Z]{1,2}$/;

function check(def: FieldDef, v: string, thisYear: number): string | null {
  switch (def.kind) {
    case "mobile":
      return /^[6-9]\d{9}$/.test(v) ? null : "must be a 10-digit Indian mobile number";
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : "is not an email address";
    case "pincode":
      return /^[1-9]\d{5}$/.test(v) ? null : "must be a 6-digit pincode";
    case "registration":
      return REG.test(v) ? null : "is not an Indian registration number (e.g. MH12AB1234 or 22BH1234AB)";
    case "year": {
      const y = Number(v);
      return /^\d{4}$/.test(v) && y >= 1990 && y <= thisYear + 1 ? null : `must be a year between 1990 and ${thisYear + 1}`;
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : "is not a date (use DD/MM/YYYY)";
    case "rupees":
      return /^\d+$/.test(v) && Number(v) > 0 ? null : "must be an amount in rupees";
    case "ncb":
      return NCB_SLABS.includes(Number(v)) && /^\d+$/.test(v) ? null : `must be one of the NCB slabs: ${NCB_SLABS.join(", ")}`;
    case "count":
      return /^\d{1,2}$/.test(v) ? null : "must be a number of claims";
    default:
      return v.length <= 500 ? null : "is too long";
  }
}

/** What stops a submission from going to insurers: missing required fields, unreadable values, inconsistent NCB. */
export function validate(line: Line, fields: Fields, today: string): Issue[] {
  const thisYear = Number(today.slice(0, 4));
  const issues: Issue[] = [];
  for (const def of FIELDS[line]) {
    const v = fields[def.key] ?? null;
    if (v === null) {
      if (def.required) issues.push({ field: def.key, message: `${def.label} is required` });
      continue;
    }
    const problem = check(def, v, thisYear);
    if (problem) issues.push({ field: def.key, message: `${def.label} ${problem}` });
  }
  if (line === "motor" && Number(fields.claimsLastYear ?? 0) > 0 && Number(fields.ncbPercent ?? 0) > 0)
    issues.push({ field: "ncbPercent", message: "NCB is lost after a claim: check the NCB or the claims count" });
  const year = Number(fields.manufactureYear);
  if (line === "motor" && fields.manufactureYear && year === thisYear + 1)
    issues.push({ field: "manufactureYear", message: "Year of manufacture is next year: check it" });
  return issues;
}
