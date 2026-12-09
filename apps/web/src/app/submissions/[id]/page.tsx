import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, configured, FieldsCatalogSchema, Id, InsurerListSchema, PrefillSchema, SubmissionSchema } from "@/lib/api";
import { kb, label, LINE_LABELS, when } from "@/lib/format";
import { approve, saveFields } from "../../actions";
import { button, input } from "../../forms";
import { Badge, ErrorNote, NeedsKey, statusTone, Table, Td } from "../../ui";

export const dynamic = "force-dynamic";

type Search = { error?: string | string[]; insurer?: string | string[] };

export default async function SubmissionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const sp = await searchParams;
  const [s, catalog] = await Promise.all([
    apiGet(`/v1/submissions/${id.data}`, SubmissionSchema),
    apiGet("/v1/fields", FieldsCatalogSchema),
  ]);
  if (!s || !catalog) notFound();
  const defs = catalog.lines.find((l) => l.line === s.line)?.fields ?? [];
  const issueFor = (key: string) => s.issues.filter((i) => i.field === key).map((i) => i.message);
  const editing = s.status === "review";
  const insurers =
    s.status === "approved" && s.line ? ((await apiGet(`/v1/insurers?line=${s.line}&limit=100`, InsurerListSchema))?.insurers ?? []) : [];
  const chosen = Id.safeParse(Array.isArray(sp.insurer) ? sp.insurer[0] : sp.insurer);
  const pre = chosen.success ? await apiGet(`/v1/submissions/${s.id}/prefill/${chosen.data}`, PrefillSchema) : null;

  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <p className="text-sm text-zinc-500">
          <Link href="/" className="hover:underline">
            Submissions
          </Link>
        </p>
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
          {s.insuredName ?? `Submission #${s.id}`} <Badge tone={statusTone(s.status)}>{label(s.status)}</Badge>
        </h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          #{s.id} · {s.line ? LINE_LABELS[s.line] : "line not set"} · from {s.sender} · {when(s.receivedAt)} UTC
          {s.extractor && ` · read by ${s.extractor === "claude" ? "Claude" : "the rule extractor"}`}
          {s.approvedBy && ` · approved by ${s.approvedBy}`}
        </p>
      </section>
      <ErrorNote error={sp.error} />
      {s.note && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{s.note}</p>}
      {s.error && s.status !== "review" && <p className="text-sm text-red-600">Last error: {s.error}</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Email</h2>
          <p className="text-sm font-medium">{s.subject || "(no subject)"}</p>
          <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
            {s.body || "(no text)"}
          </pre>
          {s.attachments.length > 0 && (
            <ul className="text-sm text-zinc-600 dark:text-zinc-400">
              {s.attachments.map((a) => (
                <li key={a.id}>
                  📎 {a.name} ({a.mediaType}, {kb(a.sizeBytes)})
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Fields</h2>
          {["queued", "running"].includes(s.status) ? (
            <p className="text-zinc-500">Still being read. Refresh in a moment.</p>
          ) : (
            <form action={saveFields} className="space-y-3">
              <input type="hidden" name="id" value={s.id} />
              <label className="flex items-center gap-2 text-sm">
                Line
                <select name="line" defaultValue={s.line ?? ""} disabled={!editing} className={input}>
                  <option value="" disabled>
                    Choose…
                  </option>
                  <option value="motor">Motor (private car)</option>
                  <option value="sme_fire">SME fire</option>
                </select>
              </label>
              {issueFor("line").map((m) => (
                <p key={m} className="text-sm text-red-600">
                  {m}
                </p>
              ))}
              {defs.map((d) => (
                <div key={d.key} className="space-y-0.5">
                  <label className="flex items-center gap-2 text-sm">
                    <span className="w-48 shrink-0">
                      {d.label}
                      {d.required && <span className="text-red-600"> *</span>}
                    </span>
                    <input name={`f:${d.key}`} defaultValue={s.fields[d.key] ?? ""} disabled={!editing} className={`${input} flex-1`} />
                  </label>
                  {s.extracted?.sources[d.key] && <p className="pl-50 text-xs text-zinc-500">from “{s.extracted.sources[d.key]}”</p>}
                  {issueFor(d.key).map((m) => (
                    <p key={m} className="pl-50 text-xs text-red-600">
                      {m}
                    </p>
                  ))}
                </div>
              ))}
              {editing && (
                <div className="flex items-end gap-2">
                  <label className="flex flex-col gap-1 text-sm">
                    Your name
                    <input name="by" required maxLength={100} className={`${input} w-40`} />
                  </label>
                  <button className={button}>Save corrections</button>
                </div>
              )}
            </form>
          )}
          {editing && (
            <form action={approve} className="flex items-end gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <input type="hidden" name="id" value={s.id} />
              <label className="flex flex-col gap-1 text-sm">
                Approver
                <input name="by" required maxLength={100} className={`${input} w-40`} aria-label="Approver" />
              </label>
              <button className={button} disabled={s.issues.length > 0}>
                Approve for insurers
              </button>
              {s.issues.length > 0 && <span className="text-sm text-zinc-500">{s.issues.length} issue(s) to fix first</span>}
            </form>
          )}
        </section>
      </div>

      {s.status === "approved" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Pre-fill an insurer quote form</h2>
          {insurers.length === 0 ? (
            <p className="text-zinc-500">
              No insurer forms for this line yet.{" "}
              <Link href="/insurers" className="underline">
                Add one
              </Link>
              .
            </p>
          ) : (
            <form className="flex items-end gap-2">
              <label className="flex flex-col gap-1 text-sm">
                Insurer
                <select name="insurer" defaultValue={chosen.success ? chosen.data : ""} className={input}>
                  <option value="" disabled>
                    Choose…
                  </option>
                  {insurers.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className={button}>Show values</button>
            </form>
          )}
          {pre && (
            <>
              {pre.missing.length > 0 && (
                <p className="text-sm text-red-600">
                  Required by {pre.insurer.name} but empty: {pre.missing.join(", ")}
                </p>
              )}
              <Table head={[`${pre.insurer.name} form field`, "Value"]}>
                {pre.values.map((v) => (
                  <tr key={v.target}>
                    <Td className="font-mono text-xs">{v.target}</Td>
                    <Td>{v.value}</Td>
                  </tr>
                ))}
              </Table>
              <details className="text-sm">
                <summary className="cursor-pointer">JSON for the portal filler</summary>
                <pre className="overflow-auto rounded-lg bg-zinc-50 p-3 text-xs dark:bg-zinc-900">
                  {JSON.stringify(Object.fromEntries(pre.values.map((v) => [v.target, v.value])), null, 2)}
                </pre>
              </details>
            </>
          )}
        </section>
      )}

      {s.edits.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Corrections</h2>
          <Table head={["Field", "Extracted", "Corrected to", "By", "When (UTC)"]}>
            {s.edits.map((e) => (
              <tr key={e.field}>
                <Td>{defs.find((d) => d.key === e.field)?.label ?? e.field}</Td>
                <Td className="text-zinc-500">{e.extracted ?? "—"}</Td>
                <Td>{e.final ?? "—"}</Td>
                <Td>{e.editedBy}</Td>
                <Td className="tabular-nums">{when(e.editedAt)}</Td>
              </tr>
            ))}
          </Table>
        </section>
      )}
    </div>
  );
}
