import express, { type RequestHandler } from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { InsurerRepository } from "./modules/insurers/repository.js";
import { insurerRoutes } from "./modules/insurers/routes.js";
import { SubmissionRepository } from "./modules/submissions/repository.js";
import { submissionRoutes } from "./modules/submissions/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    "LOG_LEVEL" | "RATE_LIMIT_PER_MINUTE" | "INGEST_RATE_LIMIT_PER_MINUTE" | "TRUST_PROXY" | "CORS_ORIGINS" | "MAX_ATTACHMENT_BYTES"
  >;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
  /** Today's date (YYYY-MM-DD) for validation; a test seam. */
  today?: () => string;
}

const INGEST = "/v1/submissions/email";

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({
  config,
  pool,
  metrics = createMetrics(),
  isShuttingDown = () => false,
  today = () => new Date().toISOString().slice(0, 10),
}: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const insurers = new InsurerRepository(pool);
  const small = express.json({ limit: "256kb" });
  // Ingest carries base64 attachments, so it gets a larger parser, and only after the key is checked.
  const ingestJson: RequestHandler = express.json({ limit: Math.ceil(config.MAX_ATTACHMENT_BYTES * 5 * 1.4) + 200_000 });

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use((req, res, next) => (req.path === INGEST ? next() : small(req, res, next)));
  app.use(
    submissionRoutes({
      repo: new SubmissionRepository(pool),
      insurers,
      authenticate,
      ingestLimit: perMinute(config.INGEST_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`),
      ingestJson,
      maxAttachmentBytes: config.MAX_ATTACHMENT_BYTES,
      today,
    }),
  );
  app.use(insurerRoutes({ repo: insurers, authenticate, idempotency: idempotency(pool) }));
  return finish(app);
}
