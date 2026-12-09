import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { PageQuery } from "../../lib/params.js";
import { FIELDS, LINES } from "../submissions/fields.js";
import { MappingField } from "./mapping.js";
import type { InsurerRepository } from "./repository.js";

const NewInsurer = z
  .object({ name: z.string().trim().min(1).max(200), line: z.enum(LINES), mapping: z.array(MappingField).min(1).max(60) })
  .superRefine((v, ctx) => {
    const keys = new Set(FIELDS[v.line].map((d) => d.key));
    v.mapping.forEach((m, i) => {
      if (!keys.has(m.field))
        ctx.addIssue({ code: "custom", path: ["mapping", i, "field"], message: `${m.field} is not a ${v.line} field` });
    });
    if (new Set(v.mapping.map((m) => m.target)).size !== v.mapping.length)
      ctx.addIssue({ code: "custom", path: ["mapping"], message: "targets must be unique" });
  });

/** Each insurer's quote form per line: which canonical field goes in which form field, and in what format. */
export function insurerRoutes({
  repo,
  authenticate,
  idempotency,
}: {
  repo: InsurerRepository;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
}): Router {
  const router = Router();

  router.post("/v1/insurers", authenticate, idempotency, async (req, res) => {
    const insurer = await repo.create(res.locals.apiKeyId!, NewInsurer.parse(req.body));
    if (!insurer) return void res.status(409).json({ error: "This insurer already has a mapping for that line" });
    res.status(201).json(insurer);
  });

  router.get("/v1/insurers", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { line } = z.object({ line: z.enum(LINES).optional() }).parse(req.query);
    res.json({ ...page, insurers: await repo.list(res.locals.apiKeyId!, line, page) });
  });

  // The canonical fields per line, so a mapping UI knows what it can map.
  router.get("/v1/fields", authenticate, (_req, res) => {
    res.json({
      lines: LINES.map((line) => ({
        line,
        fields: FIELDS[line].map(({ key, label, kind, required }) => ({ key, label, kind, required })),
      })),
    });
  });

  return router;
}
