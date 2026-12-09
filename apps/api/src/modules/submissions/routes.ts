import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { InsurerRepository } from "../insurers/repository.js";
import { prefill } from "../insurers/mapping.js";
import { validate } from "./fields.js";
import type { SubmissionRepository } from "./repository.js";
import { Approve, Edit, EmailIn, ListQuery } from "./schemas.js";

export interface SubmissionRouteDeps {
  repo: SubmissionRepository;
  insurers: InsurerRepository;
  authenticate: RequestHandler;
  ingestLimit: RequestHandler;
  /** The largest JSON body ingest accepts (attachments are base64). */
  ingestJson: RequestHandler;
  maxAttachmentBytes: number;
  today: () => string;
}

/** Ingest from the broker's mail forwarder, the review flow, and the prefill payload per insurer. */
export function submissionRoutes({
  repo,
  insurers,
  authenticate,
  ingestLimit,
  ingestJson,
  maxAttachmentBytes,
  today,
}: SubmissionRouteDeps): Router {
  const router = Router();

  router.post("/v1/submissions/email", authenticate, ingestLimit, ingestJson, async (req, res) => {
    const m = EmailIn.parse(req.body);
    const files = m.attachments.map((a) => ({ name: a.filename, mediaType: a.contentType, data: Buffer.from(a.contentBase64, "base64") }));
    const big = files.find((f) => f.data.length > maxAttachmentBytes);
    if (big) return void res.status(413).json({ error: `${big.name} is over ${maxAttachmentBytes} bytes` });
    if (!m.text && !files.length) return void res.status(400).json({ error: "The email has no text and no attachments" });
    const result = await repo.ingest(
      res.locals.apiKeyId!,
      { externalId: m.messageId, sender: m.from, subject: m.subject, body: m.text, receivedAt: m.receivedAt ?? new Date().toISOString() },
      files,
    );
    res.status(result.duplicate ? 200 : 202).json(result);
  });

  router.get("/v1/submissions", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { status } = ListQuery.parse(req.query);
    res.json({ ...page, submissions: await repo.list(res.locals.apiKeyId!, status, page) });
  });

  router.get("/v1/submissions/:id", authenticate, async (req, res) => {
    const s = await repo.get(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!s) return void res.status(404).json({ error: "Not found" });
    res.json({
      ...s,
      issues: s.line ? validate(s.line, s.fields, today()) : [{ field: "line", message: "Pick the line: motor or SME fire" }],
    });
  });

  router.post("/v1/submissions/:id/fields", authenticate, async (req, res) => {
    const owner = res.locals.apiKeyId!;
    const { id } = IdParams.parse(req.params);
    const body = Edit.parse(req.body);
    if (!(await repo.get(owner, id))) return void res.status(404).json({ error: "Not found" });
    if (!(await repo.edit(owner, id, body))) return void res.status(409).json({ error: "Only a submission in review can be edited" });
    res.status(204).end();
  });

  router.post("/v1/submissions/:id/approve", authenticate, async (req, res) => {
    const owner = res.locals.apiKeyId!;
    const { id } = IdParams.parse(req.params);
    const { by } = Approve.parse(req.body);
    const s = await repo.get(owner, id);
    if (!s) return void res.status(404).json({ error: "Not found" });
    if (s.status !== "review") return void res.status(409).json({ error: "Only a submission in review can be approved" });
    if (!s.line) return void res.status(422).json({ error: "Pick the line first" });
    const issues = validate(s.line, s.fields, today());
    if (issues.length) return void res.status(422).json({ error: "Fix the issues before approving", issues });
    if (!(await repo.approve(owner, id, by))) return void res.status(409).json({ error: "Only a submission in review can be approved" });
    res.status(204).end();
  });

  // The values to type into one insurer's quote form. Only approved submissions are released to insurers.
  router.get("/v1/submissions/:id/prefill/:insurerId", authenticate, async (req, res) => {
    const owner = res.locals.apiKeyId!;
    const { id } = IdParams.parse(req.params);
    const { id: insurerId } = IdParams.parse({ id: req.params.insurerId });
    const [s, insurer] = await Promise.all([repo.get(owner, id), insurers.get(owner, insurerId)]);
    if (!s || !insurer) return void res.status(404).json({ error: "Not found" });
    if (s.status !== "approved") return void res.status(409).json({ error: "Approve the submission first" });
    if (s.line !== insurer.line)
      return void res.status(409).json({ error: `This insurer mapping is for ${insurer.line}, the submission is ${s.line}` });
    res.json({
      insurer: { id: insurer.id, name: insurer.name, line: insurer.line },
      submissionId: s.id,
      ...prefill(insurer.mapping, s.fields),
    });
  });

  router.get("/v1/accuracy", authenticate, async (_req, res) => {
    res.json({ extractors: await repo.accuracy(res.locals.apiKeyId!) });
  });

  return router;
}
