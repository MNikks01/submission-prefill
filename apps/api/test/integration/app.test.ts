import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { FIRE_EMAIL, MOTOR_EMAIL } from "../../src/dev/samples.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { LlmError, noLlm, type Document, type Llm } from "../../src/modules/llm/claude.js";
import { SubmissionRepository } from "../../src/modules/submissions/repository.js";
import { extractByRules } from "../../src/modules/submissions/rules.js";
import { processSubmission, type WorkerDeps } from "../../src/modules/submissions/worker.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `submissionprefill_test_${process.pid}_${Date.now()}`;
const silent = { error() {} };
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 1000,
  INGEST_RATE_LIMIT_PER_MINUTE: 1000,
  TRUST_PROXY: false,
  CORS_ORIGINS: [],
  MAX_ATTACHMENT_BYTES: 50_000,
};
const PDF = Buffer.from("%PDF-1.4 fake proposal form").toString("base64");

const MAPPING = [
  { target: "VehicleRegNo", field: "registrationNumber", required: true },
  { target: "Manufacturer", field: "make", format: "upper", required: true },
  { target: "ModelName", field: "model", required: true },
  { target: "RegYear", field: "manufactureYear", required: true },
  { target: "PrevPolicyEndDate", field: "previousPolicyExpiry", format: "dd/mm/yyyy" },
  { target: "IDV", field: "idv", format: "rupees" },
  { target: "ClaimMadeYN", field: "claimsLastYear", format: "Y_N" },
  { target: "Variant", field: "variant", required: true },
];

describe.skipIf(!adminUrl)("submission prefill: ingest, extraction, review, mapping (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let repo: SubmissionRepository;
  let key: string;
  let otherKey: string;
  const seen: { text: string; documents: Document[] }[] = [];
  const down = { soft: false, hard: false };
  // A stand-in for Claude: reads text with the rule extractor and records which PDFs it was given.
  const llm: Llm = {
    enabled: true,
    extract(text, documents) {
      seen.push({ text, documents });
      if (down.hard) return Promise.reject(new LlmError("model returned 400", false));
      if (down.soft) return Promise.reject(new LlmError("model rate limited", true));
      return Promise.resolve(extractByRules(text));
    },
  };
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const post = (url: string, payload: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method: "POST", url, headers: { ...auth(k), ...headers }, payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const deps = (over: Partial<WorkerDeps> = {}): WorkerDeps => ({
    repo,
    llm,
    metrics: createMetrics(),
    log: silent,
    maxAttempts: 3,
    random: () => 0,
    ...over,
  });
  const drain = async (d = deps()) => {
    for (let i = 0; i < 50; i++) {
      await pool.query("UPDATE submissions SET run_after = now() WHERE status = 'queued'");
      const items = await repo.claim(10, 60_000);
      if (!items.length) return;
      await Promise.all(items.map((s) => processSubmission(s, d)));
    }
    throw new Error("queue did not drain");
  };
  let seq = 0;
  const ingest = async (text: string, extra: object = {}, k = key) => {
    const res = await post(
      "/v1/submissions/email",
      { messageId: `<m${++seq}@mail>`, from: "rm@broker.example", subject: "Quote", text, ...extra },
      k,
    );
    expect(res.statusCode).toBe(202);
    return Number(res.json().id);
  };
  const insurer = async (name: string, line = "motor", mapping: object[] = MAPPING) => {
    const res = await post("/v1/insurers", { name, line, mapping });
    expect(res.statusCode).toBe(201);
    return Number(res.json().id);
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    for (const p of [admin, pool]) p.on("error", () => {});
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql"]);
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    repo = new SubmissionRepository(pool);
    app = buildApp({ config, pool, today: () => "2026-12-09" });
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("extracts a motor email, takes corrections with an audit trail, approves it and prefills an insurer form", async () => {
    const id = await ingest(MOTOR_EMAIL.replace("Variant: Zeta\n", ""));
    await drain(deps({ llm: noLlm }));
    let s = (await get(`/v1/submissions/${id}`)).json();
    expect(s).toMatchObject({ status: "review", line: "motor", extractor: "rules", insuredName: "Rohan Mehta" });
    expect(s.extracted.sources.registrationNumber).toBe("Reg No: MH 12 AB 1234");
    expect(s.issues).toEqual([]);

    // Prefill is held back until a person approves.
    const ins = await insurer(`Acme General ${seq}`);
    expect((await get(`/v1/submissions/${id}/prefill/${ins}`)).statusCode).toBe(409);

    expect((await post(`/v1/submissions/${id}/fields`, { fields: { mobile: "12345", variant: "Zeta" }, by: "Priya" })).statusCode).toBe(
      204,
    );
    s = (await get(`/v1/submissions/${id}`)).json();
    expect(s.issues).toEqual([{ field: "mobile", message: "Mobile must be a 10-digit Indian mobile number" }]);
    const blocked = await post(`/v1/submissions/${id}/approve`, { by: "Priya" });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().issues).toHaveLength(1);

    expect((await post(`/v1/submissions/${id}/fields`, { fields: { mobile: "+91 98765 43211" }, by: "Priya" })).statusCode).toBe(204);
    expect((await post(`/v1/submissions/${id}/approve`, { by: "Priya" })).statusCode).toBe(204);
    s = (await get(`/v1/submissions/${id}`)).json();
    expect(s).toMatchObject({ status: "approved", approvedBy: "Priya" });
    expect(s.edits).toEqual([
      expect.objectContaining({ field: "variant", extracted: null, final: "Zeta" }),
      expect.objectContaining({ field: "mobile", extracted: "9876543210", final: "9876543211", editedBy: "Priya" }),
    ]);
    expect((await post(`/v1/submissions/${id}/fields`, { fields: { mobile: "9000000000" }, by: "x" })).statusCode).toBe(409);

    const pre = (await get(`/v1/submissions/${id}/prefill/${ins}`)).json();
    expect(pre.values).toEqual([
      { target: "VehicleRegNo", value: "MH12AB1234" },
      { target: "Manufacturer", value: "MARUTI SUZUKI" },
      { target: "ModelName", value: "Baleno" },
      { target: "RegYear", value: "2021" },
      { target: "PrevPolicyEndDate", value: "15/01/2027" },
      { target: "IDV", value: "5,40,000" },
      { target: "ClaimMadeYN", value: "N" },
      { target: "Variant", value: "Zeta" },
    ]);
    expect(pre.missing).toEqual([]);

    const acc = (await get("/v1/accuracy")).json().extractors;
    expect(acc).toEqual([{ extractor: "rules", submissions: 1, fieldsRead: 14, corrected: 1, missed: 1 }]);
  });

  it("dedupes redeliveries, rejects unsupported or oversized attachments and empty emails", async () => {
    const body = { messageId: "<dup@mail>", from: "rm@broker.example", text: MOTOR_EMAIL };
    const first = await post("/v1/submissions/email", body);
    const again = await post("/v1/submissions/email", body);
    expect(first.statusCode).toBe(202);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ id: first.json().id, duplicate: true });
    const att = (contentType: string, size: number) => [
      { filename: "rc.pdf", contentType, contentBase64: Buffer.alloc(size, 1).toString("base64") },
    ];
    expect((await post("/v1/submissions/email", { ...body, messageId: "<a1>", attachments: att("image/jpeg", 10) })).statusCode).toBe(400);
    expect(
      (await post("/v1/submissions/email", { ...body, messageId: "<a2>", attachments: att("application/pdf", 60_000) })).statusCode,
    ).toBe(413);
    expect((await post("/v1/submissions/email", { messageId: "<a3>", from: "rm@broker.example" })).statusCode).toBe(400);
    expect((await post("/v1/submissions/email", { ...body, messageId: "<a4>", from: "not-an-email" })).statusCode).toBe(400);
  });

  it("scopes submissions, insurers and prefill to the key", async () => {
    expect((await inject(app, "/v1/submissions")).statusCode).toBe(401);
    expect((await get("/v1/submissions", "sbp_wrong")).statusCode).toBe(401);
    const id = await ingest(MOTOR_EMAIL);
    await drain(deps({ llm: noLlm }));
    const ins = await insurer(`Scoped ${seq}`);
    expect((await get(`/v1/submissions/${id}`, otherKey)).statusCode).toBe(404);
    expect((await post(`/v1/submissions/${id}/fields`, { fields: {}, by: "x" }, otherKey)).statusCode).toBe(404);
    expect((await post(`/v1/submissions/${id}/approve`, { by: "x" }, otherKey)).statusCode).toBe(404);
    expect((await get(`/v1/submissions/${id}/prefill/${ins}`, otherKey)).statusCode).toBe(404);
    expect((await get("/v1/submissions", otherKey)).json().submissions).toEqual([]);
    expect((await get("/v1/insurers", otherKey)).json().insurers).toEqual([]);
    // The same message id from another key is its own submission.
    expect((await post("/v1/submissions/email", { messageId: `<m${seq}@mail>`, from: "a@b.co", text: "hi" }, otherKey)).statusCode).toBe(
      202,
    );
  });

  it("validates insurer mappings and refuses a mapping for the other line", async () => {
    expect((await post("/v1/insurers", { name: "Bad", line: "motor", mapping: [{ target: "Occ", field: "occupancy" }] })).statusCode).toBe(
      400,
    );
    expect((await post("/v1/insurers", { name: "Dup", line: "motor", mapping: [MAPPING[0], MAPPING[0]] })).statusCode).toBe(400);
    const fire = await insurer(`Fire Co ${++seq}`, "sme_fire", [{ target: "Occupancy", field: "occupancy", required: true }]);
    expect(
      (await post("/v1/insurers", { name: `Fire Co ${seq}`, line: "sme_fire", mapping: [{ target: "x", field: "occupancy" }] })).statusCode,
    ).toBe(409);
    const id = await ingest(MOTOR_EMAIL);
    await drain(deps({ llm: noLlm }));
    await post(`/v1/submissions/${id}/approve`, { by: "x" });
    expect((await get(`/v1/submissions/${id}/prefill/${fire}`)).json()).toEqual({
      error: "This insurer mapping is for sme_fire, the submission is motor",
    });
    expect((await get("/v1/fields")).json().lines.map((l: { line: string }) => l.line)).toEqual(["motor", "sme_fire"]);
  });

  it("sends PDFs to the model, retries a rate limit, and falls back to rules when the model is gone", async () => {
    const id = await ingest(FIRE_EMAIL, {
      attachments: [
        { filename: "proposal.pdf", contentType: "application/pdf", contentBase64: PDF },
        { filename: "schedule.txt", contentType: "text/plain", contentBase64: Buffer.from("Stock: 90 lakh").toString("base64") },
      ],
    });
    down.soft = true;
    for (const s of await repo.claim(10, 60_000)) await processSubmission(s, deps());
    expect((await get(`/v1/submissions/${id}`)).json()).toMatchObject({ status: "queued", error: "model rate limited" });
    expect(seen.at(-1)!.documents).toEqual([{ name: "proposal.pdf", mediaType: "application/pdf", base64: PDF }]);
    expect(seen.at(-1)!.text).toContain("--- schedule.txt ---\nStock: 90 lakh");
    down.soft = false;
    down.hard = true;
    await drain();
    down.hard = false;
    const s = (await get(`/v1/submissions/${id}`)).json();
    expect(s).toMatchObject({ status: "review", extractor: "rules", line: "sme_fire" });
    expect(s.note).toMatch(/model could not read.*1 PDF attachment\(s\) were not read/);
    expect(s.attachments.map((a: { name: string }) => a.name)).toEqual(["proposal.pdf", "schedule.txt"]);
  });

  it("asks the reviewer to pick the line when the email gives no signal, and lets them switch it", async () => {
    const id = await ingest("Please send quotes asap, customer Anil Kumar, 9988776655");
    await drain();
    let s = (await get(`/v1/submissions/${id}`)).json();
    expect(s).toMatchObject({ line: null, extractor: "claude", note: "Could not tell motor from SME fire: pick the line." });
    expect(s.issues).toEqual([{ field: "line", message: "Pick the line: motor or SME fire" }]);
    expect((await post(`/v1/submissions/${id}/approve`, { by: "x" })).statusCode).toBe(422);
    await post(`/v1/submissions/${id}/fields`, { line: "sme_fire", fields: { insuredName: "Anil Kumar", mobile: "9988776655" }, by: "x" });
    s = (await get(`/v1/submissions/${id}`)).json();
    expect(s.line).toBe("sme_fire");
    expect(s.issues.map((i: { field: string }) => i.field)).toEqual(["pincode", "occupancy", "riskAddress"]);
  });

  it("never lets two workers claim the same submission", async () => {
    for (let i = 0; i < 6; i++) await ingest(MOTOR_EMAIL);
    const [a, b] = await Promise.all([repo.claim(5, 60_000), repo.claim(5, 60_000)]);
    const ids = [...a, ...b].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    await Promise.all([...a, ...b].map((s) => processSubmission(s, deps({ llm: noLlm }))));
    await drain(deps({ llm: noLlm }));
    expect((await get("/v1/submissions?status=queued")).json().submissions).toEqual([]);
  });

  it("replays an idempotent insurer create", async () => {
    const body = { name: `Idem ${++seq}`, line: "motor", mapping: MAPPING };
    const r1 = await post("/v1/insurers", body, key, { "idempotency-key": `insurer-${seq}-abc` });
    const r2 = await post("/v1/insurers", body, key, { "idempotency-key": `insurer-${seq}-abc` });
    expect(r1.statusCode).toBe(201);
    expect(r2.json().id).toBe(r1.json().id);
  });
});
