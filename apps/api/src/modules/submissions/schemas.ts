import { z } from "zod";
import { ALL_KEYS, LINES } from "./fields.js";

/** application/pdf goes to the model; text attachments are read inline. Other types (images, Excel) are rejected. */
export const MEDIA_TYPES = ["application/pdf", "text/plain", "text/csv"] as const;

export const EmailIn = z.object({
  /** The provider's Message-ID: a redelivery with the same id is ignored. */
  messageId: z.string().trim().min(1).max(300),
  from: z.email().max(320),
  subject: z.string().trim().max(500).default(""),
  text: z.string().trim().max(50_000).default(""),
  receivedAt: z.iso.datetime({ offset: true }).optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(200),
        contentType: z.enum(MEDIA_TYPES),
        contentBase64: z.base64().max(14_000_000),
      }),
    )
    .max(5)
    .default([]),
});
export type EmailIn = z.infer<typeof EmailIn>;

export const Status = z.enum(["queued", "running", "review", "approved", "failed"]);
export const ListQuery = z.object({ status: Status.optional() });

const Key = z.enum(ALL_KEYS as [string, ...string[]]);
/** A reviewer's corrections. null clears a field. */
export const Edit = z.object({
  line: z.enum(LINES).optional(),
  fields: z.partialRecord(Key, z.string().max(500).nullable()).default({}),
  by: z.string().trim().min(1).max(100),
});
export const Approve = z.object({ by: z.string().trim().min(1).max(100) });
