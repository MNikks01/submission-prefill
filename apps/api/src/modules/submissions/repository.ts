import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import { FIELDS, normalize, type Fields, type Line } from "./fields.js";
import type { Extraction } from "./rules.js";

export type Status = "queued" | "running" | "review" | "approved" | "failed";

export interface SubmissionSummary {
  id: number;
  sender: string;
  subject: string;
  receivedAt: string;
  status: Status;
  line: Line | null;
  insuredName: string | null;
  extractor: "claude" | "rules" | null;
}

export interface Submission extends SubmissionSummary {
  body: string;
  fields: Fields;
  extracted: Extraction | null;
  note: string | null;
  error: string | null;
  attempts: number;
  approvedBy: string | null;
  approvedAt: string | null;
  attachments: { id: number; name: string; mediaType: string; sizeBytes: number }[];
  edits: { field: string; extracted: string | null; final: string | null; editedBy: string; editedAt: string }[];
}

export interface Claimed {
  id: number;
  attempts: number;
  subject: string;
  body: string;
  attachments: { name: string; mediaType: string; data: Buffer }[];
}

interface SummaryRow {
  id: string;
  sender: string;
  subject: string;
  received_at: Date;
  status: Status;
  line: Line | null;
  fields: Fields;
  extractor: "claude" | "rules" | null;
}
interface Row extends SummaryRow {
  body: string;
  extracted: Extraction | null;
  note: string | null;
  error: string | null;
  attempts: number;
  approved_by: string | null;
  approved_at: Date | null;
}

const toSummary = (r: SummaryRow): SubmissionSummary => ({
  id: Number(r.id),
  sender: r.sender,
  subject: r.subject,
  receivedAt: r.received_at.toISOString(),
  status: r.status,
  line: r.line,
  insuredName: r.fields.insuredName ?? null,
  extractor: r.extractor,
});

const SUMMARY = "id, sender, subject, received_at, status, line, fields, extractor";

export class SubmissionRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Stores the email and its attachments in one transaction; a repeated message id returns the first submission. */
  async ingest(
    owner: number,
    m: { externalId: string; sender: string; subject: string; body: string; receivedAt: string },
    attachments: { name: string; mediaType: string; data: Buffer }[],
  ): Promise<{ id: number; duplicate: boolean }> {
    return transaction(this.pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO submissions (api_key_id, external_id, sender, subject, body, received_at) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (api_key_id, external_id) DO NOTHING RETURNING id`,
        [owner, m.externalId, m.sender, m.subject, m.body, m.receivedAt],
      );
      if (!rows[0]) {
        const existing = await client.query<{ id: string }>("SELECT id FROM submissions WHERE api_key_id = $1 AND external_id = $2", [
          owner,
          m.externalId,
        ]);
        return { id: Number(existing.rows[0]!.id), duplicate: true };
      }
      for (const a of attachments)
        await client.query("INSERT INTO attachments (submission_id, name, media_type, data, size_bytes) VALUES ($1, $2, $3, $4, $5)", [
          rows[0].id,
          a.name,
          a.mediaType,
          a.data,
          a.data.length,
        ]);
      return { id: Number(rows[0].id), duplicate: false };
    });
  }

  async list(owner: number, status: Status | undefined, page: PageQuery): Promise<SubmissionSummary[]> {
    const { rows } = await this.pool.query<SummaryRow>(
      `SELECT ${SUMMARY} FROM submissions WHERE api_key_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY id DESC LIMIT $3 OFFSET $4`,
      [owner, status ?? null, page.limit, page.offset],
    );
    return rows.map(toSummary);
  }

  async get(owner: number, id: number): Promise<Submission | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${SUMMARY}, body, extracted, note, error, attempts, approved_by, approved_at FROM submissions WHERE api_key_id = $1 AND id = $2`,
      [owner, id],
    );
    const r = rows[0];
    if (!r) return undefined;
    const [att, edits] = await Promise.all([
      this.pool.query<{ id: string; name: string; media_type: string; size_bytes: number }>(
        "SELECT id, name, media_type, size_bytes FROM attachments WHERE submission_id = $1 ORDER BY id",
        [id],
      ),
      this.pool.query<{ field: string; extracted: string | null; final: string | null; edited_by: string; edited_at: Date }>(
        "SELECT field, extracted, final, edited_by, edited_at FROM field_edits WHERE submission_id = $1 ORDER BY edited_at",
        [id],
      ),
    ]);
    return {
      ...toSummary(r),
      body: r.body,
      fields: r.fields,
      extracted: r.extracted,
      note: r.note,
      error: r.error,
      attempts: r.attempts,
      approvedBy: r.approved_by,
      approvedAt: r.approved_at && r.approved_at.toISOString(),
      attachments: att.rows.map((a) => ({ id: Number(a.id), name: a.name, mediaType: a.media_type, sizeBytes: a.size_bytes })),
      edits: edits.rows.map((e) => ({
        field: e.field,
        extracted: e.extracted,
        final: e.final,
        editedBy: e.edited_by,
        editedAt: e.edited_at.toISOString(),
      })),
    };
  }

  /**
   * Applies a reviewer's corrections under a row lock, and records each changed field against what the extractor
   * said. Only a submission in review can be edited. Returns false when it is not in review.
   */
  async edit(
    owner: number,
    id: number,
    e: { line?: Line | undefined; fields: Record<string, string | null | undefined>; by: string },
  ): Promise<boolean> {
    return transaction(this.pool, async (client) => {
      const { rows } = await client.query<{ line: Line | null; fields: Fields; extracted: Extraction | null; status: Status }>(
        "SELECT line, fields, extracted, status FROM submissions WHERE api_key_id = $1 AND id = $2 FOR UPDATE",
        [owner, id],
      );
      const s = rows[0];
      if (!s || s.status !== "review") return false;
      const line = e.line ?? s.line;
      const keys = line ? FIELDS[line].map((d) => d.key) : [];
      const fields: Fields = Object.fromEntries(keys.map((k) => [k, s.fields[k] ?? null]));
      for (const [k, raw] of Object.entries(e.fields)) {
        if (raw === undefined || !keys.includes(k)) continue;
        const v = normalize(k, raw);
        if (v === fields[k]) continue;
        fields[k] = v;
        await client.query(
          `INSERT INTO field_edits (submission_id, field, extracted, final, edited_by) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (submission_id, field) DO UPDATE SET final = EXCLUDED.final, edited_by = EXCLUDED.edited_by, edited_at = now()`,
          [id, k, s.extracted?.fields[k] ?? null, v, e.by],
        );
      }
      await client.query("UPDATE submissions SET line = $2, fields = $3 WHERE id = $1", [id, line, JSON.stringify(fields)]);
      return true;
    });
  }

  /** Approves a submission still in review; the caller has already checked it has no validation issues. */
  async approve(owner: number, id: number, by: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE submissions SET status = 'approved', approved_by = $3, approved_at = now() WHERE api_key_id = $1 AND id = $2 AND status = 'review'",
      [owner, id, by],
    );
    return rowCount === 1;
  }

  /** Leases due submissions, plus any whose lease expired (a worker died); SKIP LOCKED keeps workers from double-claiming. */
  async claim(limit: number, leaseMs: number): Promise<Claimed[]> {
    const { rows } = await this.pool.query<{ id: string; attempts: number; subject: string; body: string }>(
      `WITH due AS (
         SELECT id FROM submissions
         WHERE (status = 'queued' AND run_after <= now()) OR (status = 'running' AND locked_until < now())
         ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE submissions s SET status = 'running', attempts = s.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE s.id = due.id
       RETURNING s.id, s.attempts, s.subject, s.body`,
      [limit, leaseMs],
    );
    if (!rows.length) return [];
    const att = await this.pool.query<{ submission_id: string; name: string; media_type: string; data: Buffer }>(
      "SELECT submission_id, name, media_type, data FROM attachments WHERE submission_id = ANY($1::bigint[]) ORDER BY id",
      [rows.map((r) => r.id)],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      attempts: r.attempts,
      subject: r.subject,
      body: r.body,
      attachments: att.rows.filter((a) => a.submission_id === r.id).map((a) => ({ name: a.name, mediaType: a.media_type, data: a.data })),
    }));
  }

  /** Every extraction ends in review: a person checks it before it goes to any insurer. */
  async extracted(id: number, x: Extraction, by: "claude" | "rules", note: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE submissions SET status = 'review', locked_until = NULL, line = $2, fields = $3, extracted = $4, extractor = $5, note = $6, error = NULL
       WHERE id = $1 AND status = 'running'`,
      [id, x.line, JSON.stringify(x.fields), JSON.stringify(x), by, note],
    );
  }

  async retry(id: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE submissions SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'running'`,
      [id, delayMs, error],
    );
  }

  async fail(id: number, error: string): Promise<void> {
    await this.pool.query(
      "UPDATE submissions SET status = 'failed', locked_until = NULL, error = $2 WHERE id = $1 AND status = 'running'",
      [id, error],
    );
  }

  async backlog(): Promise<{ queue: number; review: number }> {
    const { rows } = await this.pool.query<{ queue: number; review: number }>(
      "SELECT count(*) FILTER (WHERE status IN ('queued', 'running'))::int AS queue, count(*) FILTER (WHERE status = 'review')::int AS review FROM submissions",
    );
    return rows[0]!;
  }

  /**
   * How often reviewers changed what each extractor read, over approved submissions: a value the extractor filled
   * and the reviewer changed is a correction; one it left empty and the reviewer filled is a miss.
   */
  async accuracy(
    owner: number,
  ): Promise<{ extractor: string; submissions: number; fieldsRead: number; corrected: number; missed: number }[]> {
    const { rows } = await this.pool.query<{
      extractor: string;
      submissions: number;
      fields_read: number;
      corrected: number;
      missed: number;
    }>(
      `SELECT s.extractor, count(DISTINCT s.id)::int AS submissions,
         (SELECT count(*) FROM submissions s2, jsonb_each(s2.extracted->'fields') f
          WHERE s2.api_key_id = $1 AND s2.status = 'approved' AND s2.extractor = s.extractor AND f.value <> 'null'::jsonb)::int AS fields_read,
         count(e.field) FILTER (WHERE e.extracted IS NOT NULL AND e.final IS DISTINCT FROM e.extracted)::int AS corrected,
         count(e.field) FILTER (WHERE e.extracted IS NULL AND e.final IS NOT NULL)::int AS missed
       FROM submissions s LEFT JOIN field_edits e ON e.submission_id = s.id
       WHERE s.api_key_id = $1 AND s.status = 'approved' AND s.extractor IS NOT NULL
       GROUP BY s.extractor ORDER BY s.extractor`,
      [owner],
    );
    return rows.map((r) => ({
      extractor: r.extractor,
      submissions: r.submissions,
      fieldsRead: r.fields_read,
      corrected: r.corrected,
      missed: r.missed,
    }));
  }
}
