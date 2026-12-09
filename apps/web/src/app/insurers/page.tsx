import { apiGet, configured, FieldsCatalogSchema, InsurerListSchema } from "@/lib/api";
import { LINE_LABELS } from "@/lib/format";
import { NewInsurerForm } from "../forms";
import { Empty, NeedsKey, Table, Td } from "../ui";

export const dynamic = "force-dynamic";

const EXAMPLE = JSON.stringify(
  [
    { target: "VehicleRegNo", field: "registrationNumber", required: true },
    { target: "Manufacturer", field: "make", format: "upper", required: true },
    { target: "PrevPolicyEndDate", field: "previousPolicyExpiry", format: "dd/mm/yyyy" },
  ],
  null,
  1,
);

export default async function InsurersPage() {
  if (!configured()) return <NeedsKey />;
  const [list, catalog] = await Promise.all([
    apiGet("/v1/insurers?limit=100", InsurerListSchema),
    apiGet("/v1/fields", FieldsCatalogSchema),
  ]);
  const insurers = list?.insurers ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Insurer forms</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Each insurer&apos;s quote form names and formats fields its own way. Map them once per line, and every approved submission
          pre-fills that form. Formats: as_is, upper, dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd, rupees, lakh, yes_no, Y_N.
        </p>
      </section>
      <NewInsurerForm example={EXAMPLE} />
      <Table
        head={["Insurer", "Line", "Mapped fields"]}
        empty={insurers.length ? undefined : <Empty cols={3}>No insurer forms yet.</Empty>}
      >
        {insurers.map((i) => (
          <tr key={i.id}>
            <Td className="font-medium">{i.name}</Td>
            <Td>{LINE_LABELS[i.line]}</Td>
            <Td className="text-xs">
              {i.mapping.map((m) => `${m.target} ← ${m.field}${m.format === "as_is" ? "" : ` (${m.format})`}`).join(", ")}
            </Td>
          </tr>
        ))}
      </Table>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Fields you can map</h2>
        {catalog?.lines.map((l) => (
          <p key={l.line} className="text-sm text-zinc-600 dark:text-zinc-400">
            <span className="font-medium">{LINE_LABELS[l.line]}:</span> {l.fields.map((f) => `${f.key}${f.required ? "*" : ""}`).join(", ")}
          </p>
        ))}
      </section>
    </div>
  );
}
