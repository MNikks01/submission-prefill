"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiPost, CreatedSchema, Id } from "@/lib/api";

export type FormState = { error: string | null; done: number };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
/** Sends the person back to the page with the API's message, for forms that have no form state. */
const back = (path: string, error: string): never => redirect(`${path}?error=${encodeURIComponent(error.slice(0, 300))}`);

/** A submission pasted by hand, for emails that never reached the forwarder. */
export async function pasteEmail(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/submissions/email", {
    messageId: `web-${randomUUID()}`,
    from: field(form, "from"),
    subject: field(form, "subject"),
    text: field(form, "text"),
  });
  if (!res.ok) return { ...prev, error: res.error };
  redirect(`/submissions/${CreatedSchema.parse(res.data).id}`);
}

/** Saves the review form. Every field of the line is sent; the API records only the ones that changed. */
export async function saveFields(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const path = `/submissions/${id}`;
  const fields: Record<string, string | null> = {};
  for (const [k, v] of form.entries()) if (k.startsWith("f:") && typeof v === "string") fields[k.slice(2)] = v.trim() || null;
  const line = field(form, "line");
  const res = await apiPost(`/v1${path}/fields`, { ...(line ? { line } : {}), fields, by: field(form, "by") });
  if (!res.ok) back(path, res.error);
  revalidatePath(path);
  redirect(path);
}

export async function approve(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const path = `/submissions/${id}`;
  const res = await apiPost(`/v1${path}/approve`, { by: field(form, "by") });
  if (!res.ok) back(path, res.error);
  revalidatePath(path);
  revalidatePath("/");
  redirect(path);
}

const Mapping = z.array(z.unknown());

/** Creates an insurer's form mapping from the JSON the operations team pasted. */
export async function createInsurer(prev: FormState, form: FormData): Promise<FormState> {
  let mapping: unknown;
  try {
    mapping = Mapping.parse(JSON.parse(field(form, "mapping")));
  } catch {
    return { ...prev, error: 'The mapping must be a JSON list like [{"target": "VehicleRegNo", "field": "registrationNumber"}]' };
  }
  const res = await apiPost("/v1/insurers", { name: field(form, "name"), line: field(form, "line"), mapping });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/insurers");
  return { error: null, done: prev.done + 1 };
}
