import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const Line = z.enum(["motor", "sme_fire"]);
export const Status = z.enum(["queued", "running", "review", "approved", "failed"]);
const FieldsSchema = z.record(z.string(), z.string().nullable());

export const SummarySchema = z.object({
  id: z.number(),
  sender: z.string(),
  subject: z.string(),
  receivedAt: z.string(),
  status: Status,
  line: Line.nullable(),
  insuredName: z.string().nullable(),
  extractor: z.enum(["claude", "rules"]).nullable(),
});
export const SubmissionListSchema = z.object({ submissions: z.array(SummarySchema) });

export const SubmissionSchema = SummarySchema.extend({
  body: z.string(),
  fields: FieldsSchema,
  extracted: z.object({ line: Line.nullable(), fields: FieldsSchema, sources: z.record(z.string(), z.string()) }).nullable(),
  note: z.string().nullable(),
  error: z.string().nullable(),
  attempts: z.number(),
  approvedBy: z.string().nullable(),
  approvedAt: z.string().nullable(),
  attachments: z.array(z.object({ id: z.number(), name: z.string(), mediaType: z.string(), sizeBytes: z.number() })),
  edits: z.array(
    z.object({
      field: z.string(),
      extracted: z.string().nullable(),
      final: z.string().nullable(),
      editedBy: z.string(),
      editedAt: z.string(),
    }),
  ),
  issues: z.array(z.object({ field: z.string(), message: z.string() })),
});
export type Submission = z.infer<typeof SubmissionSchema>;

const FieldDef = z.object({ key: z.string(), label: z.string(), kind: z.string(), required: z.boolean() });
export const FieldsCatalogSchema = z.object({ lines: z.array(z.object({ line: Line, fields: z.array(FieldDef) })) });

export const InsurerSchema = z.object({
  id: z.number(),
  name: z.string(),
  line: Line,
  mapping: z.array(z.object({ target: z.string(), field: z.string(), format: z.string(), required: z.boolean() })),
  createdAt: z.string(),
});
export const InsurerListSchema = z.object({ insurers: z.array(InsurerSchema) });

export const PrefillSchema = z.object({
  insurer: z.object({ id: z.number(), name: z.string(), line: Line }),
  submissionId: z.number(),
  values: z.array(z.object({ target: z.string(), value: z.string() })),
  missing: z.array(z.string()),
});

export const AccuracySchema = z.object({
  extractors: z.array(
    z.object({ extractor: z.string(), submissions: z.number(), fieldsRead: z.number(), corrected: z.number(), missed: z.number() }),
  ),
});
export const CreatedSchema = z.object({ id: z.number() });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

/** Server-side POST for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method: "POST", body: JSON.stringify(body) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "mobile: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
