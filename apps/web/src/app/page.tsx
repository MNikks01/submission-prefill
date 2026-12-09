import Link from "next/link";
import { AccuracySchema, apiGet, configured, Status, SubmissionListSchema } from "@/lib/api";
import { kept, label, LINE_LABELS, when } from "@/lib/format";
import { PasteEmailForm } from "./forms";
import { Badge, Empty, NeedsKey, statusTone, Table, Td } from "./ui";

export const dynamic = "force-dynamic";

const TABS = [
  { status: "review", title: "To review" },
  { status: "approved", title: "Approved" },
  { status: "failed", title: "Failed" },
  { status: "", title: "All" },
];

export default async function SubmissionsPage({ searchParams }: { searchParams: Promise<{ status?: string | string[] }> }) {
  if (!configured()) return <NeedsKey />;
  const raw = (await searchParams).status;
  const status = Status.safeParse(Array.isArray(raw) ? raw[0] : (raw ?? "review"));
  const q = status.success ? `&status=${status.data}` : "";
  const [list, acc] = await Promise.all([
    apiGet(`/v1/submissions?limit=100${q}`, SubmissionListSchema),
    apiGet("/v1/accuracy", AccuracySchema),
  ]);
  const subs = list?.submissions ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Submissions</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Customer and RM emails forwarded here are read into one set of fields. Check them once, approve, and every insurer&apos;s quote
          form is pre-filled from the same data instead of being re-keyed.
        </p>
        {acc?.extractors.length ? (
          <p className="text-sm text-zinc-500">
            Extraction accuracy on approved submissions:{" "}
            {acc.extractors
              .map((e) => `${e.extractor} kept ${kept(e.fieldsRead, e.corrected)} of ${e.fieldsRead} values, missed ${e.missed}`)
              .join(" · ")}
          </p>
        ) : null}
      </section>
      <PasteEmailForm />
      <nav className="flex gap-2 text-sm">
        {TABS.map((t) => {
          const active = (status.success ? status.data : "") === t.status;
          return (
            <Link
              key={t.title}
              href={`/?status=${t.status}`}
              className={`rounded-md px-3 py-1 ${active ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 dark:text-zinc-400"}`}
            >
              {t.title}
            </Link>
          );
        })}
      </nav>
      <Table
        head={["#", "Insured", "Line", "From", "Subject", "Status", "Received (UTC)"]}
        empty={subs.length ? undefined : <Empty cols={7}>Nothing here.</Empty>}
      >
        {subs.map((s) => (
          <tr key={s.id}>
            <Td>
              <Link href={`/submissions/${s.id}`} className="font-medium underline-offset-4 hover:underline">
                #{s.id}
              </Link>
            </Td>
            <Td>{s.insuredName ?? "—"}</Td>
            <Td>{s.line ? LINE_LABELS[s.line] : "—"}</Td>
            <Td className="text-zinc-600 dark:text-zinc-400">{s.sender}</Td>
            <Td className="max-w-xs truncate">{s.subject || "—"}</Td>
            <Td>
              <Badge tone={statusTone(s.status)}>{label(s.status)}</Badge>
            </Td>
            <Td className="tabular-nums">{when(s.receivedAt)}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
