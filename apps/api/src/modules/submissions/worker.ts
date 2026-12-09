import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { LlmError, type Llm } from "../llm/claude.js";
import type { Claimed, SubmissionRepository } from "./repository.js";
import { extractByRules, type Extraction } from "./rules.js";

export interface WorkerDeps {
  repo: SubmissionRepository;
  llm: Llm;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
}

/** The email and its text attachments as one document for the extractors. */
export const textOf = (s: Claimed) =>
  [
    `Subject: ${s.subject}`,
    s.body,
    ...s.attachments.filter((a) => a.mediaType !== "application/pdf").map((a) => `--- ${a.name} ---\n${a.data.toString("utf8")}`),
  ].join("\n");

/**
 * Extracts one submission. Claude reads the email and its PDFs; a retryable model failure goes back on the queue with
 * backoff, and once retries run out (or without a key) the rule extractor reads the text instead. Either way the
 * submission lands in review: nothing reaches an insurer form until a person approves it.
 */
export async function processSubmission(s: Claimed, d: WorkerDeps): Promise<void> {
  if (s.attempts > d.maxAttempts) return d.repo.fail(s.id, `gave up after ${d.maxAttempts} attempts`);
  const text = textOf(s);
  const pdfs = s.attachments.filter((a) => a.mediaType === "application/pdf");
  let x: Extraction;
  let by: "claude" | "rules" = "rules";
  let note: string | null = null;
  if (d.llm.enabled) {
    try {
      x = await d.metrics.track("anthropic", () =>
        d.llm.extract(
          text,
          pdfs.map((p) => ({ name: p.name, mediaType: p.mediaType, base64: p.data.toString("base64") })),
        ),
      );
      d.metrics.llmCalls.inc({ purpose: "extract", status: "ok" });
      by = "claude";
    } catch (err) {
      if (err instanceof LlmError && err.retryable && s.attempts < d.maxAttempts) {
        d.metrics.llmCalls.inc({ purpose: "extract", status: "retry" });
        return d.repo.retry(s.id, backoffMs(s.attempts, d.random), err.message);
      }
      d.metrics.llmCalls.inc({ purpose: "extract", status: "failed" });
      d.log.error({ err, submissionId: s.id }, "extraction by model failed; using the rule extractor");
      x = extractByRules(text);
      note = "The model could not read this submission, so the rule extractor did.";
    }
  } else {
    x = extractByRules(text);
  }
  if (by === "rules" && pdfs.length)
    note = [note, `${pdfs.length} PDF attachment(s) were not read: check them by hand.`].filter(Boolean).join(" ");
  if (!x.line) note = [note, "Could not tell motor from SME fire: pick the line."].filter(Boolean).join(" ");
  d.metrics.submissions.inc({ extractor: by });
  await d.repo.extracted(s.id, x, by, note);
}
