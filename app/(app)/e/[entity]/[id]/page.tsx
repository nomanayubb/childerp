import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession, guardPage, assertEntity } from "@/lib/auth";
import { canEntity, actionNeeds } from "@/lib/permissions";
import { entityMap, actionApplies } from "@/lib/schema";
import { all } from "@/lib/db";
import { recordHistory } from "@/lib/audit";
import { plain } from "@/lib/format";
import { getRow, num, FBR_DOCS } from "@/lib/crud";
import { deleteEntity, doAction } from "@/lib/actions";
import { loadFormSupport } from "@/lib/formdata";
import { today } from "@/lib/format";
import EntityForm from "@/components/EntityForm";
import ConfirmButton from "@/components/ConfirmButton";
import Flash, { first } from "@/components/Flash";
import Panel from "@/components/Panels";

type SP = Record<string, string | string[] | undefined>;

export default async function EntityDetail({ params, searchParams }: { params: Promise<{ entity: string; id: string }>; searchParams: Promise<SP> }) {
  const s = await requireSession();
  const { entity, id } = await params;
  const sp = await searchParams;
  const e = entityMap[entity];
  const numId = Number(id);
  if (!e || !Number.isInteger(numId)) notFound();
  guardPage(() => assertEntity(s, e, "view"));
  const doc = getRow(s.companyId, e, numId);
  if (!doc) notFound();

  const { row, lines } = doc;
  const fbrLocked = FBR_DOCS.includes(e.key) && row.fbr_status === "Accepted";
  const readOnly = !canEntity(s, e, "edit");
  const locked = !!e.lock?.includes(row.status) || fbrLocked || readOnly;
  const actions = (e.actions ?? []).filter((a) => actionApplies(a, row) && canEntity(s, e, actionNeeds(a)));
  const canDelete = canEntity(s, e, "full");
  const title = row.number ?? row.name ?? row.title ?? `#${row.id}`;
  const due = Math.max(num(row.total) + num(row.debited) - num(row.st_withheld) - num(row.debit_withheld) - num(row.paid) - num(row.credited), 0);
  const related = relatedDocs(s.companyId, e.key, row.id);
  const history = recordHistory(s.companyId, e.key, row.id);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <Link href={`/e/${e.key}`} className="text-sm text-teal-700 hover:underline">← {e.plural}</Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">
            {e.label} {title} {row.status && <span className="badge ml-2 align-middle">{row.status}</span>}
          </h1>
          <div className="flex flex-wrap gap-2">
            {e.print && <Link href={`/e/${e.key}/${row.id}/print`} className="btn" target="_blank">🖨 Print</Link>}
            {e.key === "sales_invoices" && ["Posted", "Partially Paid"].includes(row.status) && canEntity(s, entityMap.receipts, "edit") && (
              <Link href={`/e/receipts/new?invoice_id=${row.id}&amount=${due.toFixed(2)}`} className="btn btn-primary">Receive payment</Link>
            )}
            {e.key === "purchase_bills" && ["Posted", "Partially Paid"].includes(row.status) && canEntity(s, entityMap.vendor_payments, "edit") && (
              <Link href={`/e/vendor_payments/new?bill_id=${row.id}&amount=${due.toFixed(2)}`} className="btn btn-primary">Pay bill</Link>
            )}
            {actions.map((a) => (
              <form key={a.key} action={doAction}>
                <input type="hidden" name="__entity" value={e.key} />
                <input type="hidden" name="__id" value={row.id} />
                <input type="hidden" name="__action" value={a.key} />
                <ConfirmButton message={a.confirm} className={`btn ${a.style === "primary" ? "btn-primary" : a.style === "danger" ? "btn-danger" : ""}`}>{a.label}</ConfirmButton>
              </form>
            ))}
            {!locked && canDelete && (
              <form action={deleteEntity}>
                <input type="hidden" name="__entity" value={e.key} />
                <input type="hidden" name="__id" value={row.id} />
                <ConfirmButton message="Delete this record permanently?" className="btn btn-danger">Delete</ConfirmButton>
              </form>
            )}
          </div>
        </div>
      </div>

      <Flash msg={first(sp.msg)} error={first(sp.error)} />
      {locked && (
        <p className="rounded-md bg-slate-100 p-3 text-sm text-slate-600">
          {fbrLocked ? <>This {e.label.toLowerCase()} was accepted by FBR and is locked from editing.</>
            : e.lock?.includes(row.status) ? <>This record is <strong>{row.status}</strong> and is locked from editing.</>
            : <>You have view-only access to {e.plural.toLowerCase()}.</>}
        </p>
      )}

      <EntityForm
        key={`${row.id}-${row.status}-${row.total ?? ""}`}
        entity={e} row={row} lines={lines} locked={locked} preset={{}} today={today()} discountRate={returnDiscountRate(s.companyId, e.key, row)}
        {...loadFormSupport(s.companyId, e)}
      />

      {related.length > 0 && (
        <section className="card p-5">
          <h2 className="mb-3 font-semibold">{e.key === "pos_sales" ? "Refunds" : "Payments, returns, credit and debit notes"}</h2>
          <table className="tbl">
            <thead><tr><th>Document</th><th>Type</th><th>Date</th><th className="text-right">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {related.map((r) => (
                <tr key={`${r.entity}-${r.id}`}>
                  <td><Link className="text-teal-700 hover:underline" href={`/e/${r.entity}/${r.id}`}>{r.number}</Link></td>
                  <td>{r.kind}</td><td>{r.date}</td><td className="text-right">{plain(r.amount)}</td><td><span className="badge">{r.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {e.panel && <Panel kind={e.panel} companyId={s.companyId} row={row} canAct={canEntity(s, e, e.key === "bank_reconciliations" ? "edit" : "full")} entity={e.key} />}

      {history.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer px-5 py-3 font-semibold">History <span className="text-sm font-normal text-slate-500">({history.length} entr{history.length === 1 ? "y" : "ies"} — who changed what)</span></summary>
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {history.map((h) => (
              <li key={h.id} className="px-5 py-2 text-sm">
                <div><span className="tabular-nums text-slate-500">{h.at}</span> · <strong>{h.user_name ?? "—"}</strong> · {h.summary}</div>
                {h.details && h.details !== "No changes" && <div className="mt-0.5 whitespace-pre-wrap text-slate-600">{h.details}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** For returns/refunds: the original document's discount as a share of its subtotal. */
function returnDiscountRate(companyId: number, entity: string, row: Record<string, unknown>): number | null {
  const src = ({ credit_notes: ["sales_invoices", "invoice_id"], purchase_returns: ["purchase_bills", "bill_id"], pos_returns: ["pos_sales", "sale_id"] } as Record<string, [string, string]>)[entity];
  if (!src) return null;
  const doc = all<{ subtotal: number; discount: number }>(`SELECT subtotal, discount FROM "${src[0]}" WHERE id=? AND company_id=?`, row[src[1]], companyId)[0];
  return doc && Number(doc.subtotal) > 0 ? Number(doc.discount) / Number(doc.subtotal) : 0;
}

type Rel = { entity: string; id: number; number: string; kind: string; date: string; amount: number; status: string };

/** Payments and credit/debit notes recorded against an invoice or bill. */
function relatedDocs(companyId: number, entity: string, id: number): Rel[] {
  if (entity === "sales_invoices") {
    return [
      ...all<Rel>(`SELECT 'receipts' entity, id, number, 'Payment received' kind, date, amount, status FROM receipts WHERE company_id=? AND invoice_id=?`, companyId, id),
      ...all<Rel>(`SELECT 'credit_notes' entity, id, number, 'Credit note' kind, date, total amount, status FROM credit_notes WHERE company_id=? AND invoice_id=?`, companyId, id),
      ...all<Rel>(`SELECT 'sales_debit_notes' entity, id, number, 'Debit note (extra charge)' kind, date, total amount, status FROM sales_debit_notes WHERE company_id=? AND invoice_id=?`, companyId, id),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  if (entity === "purchase_bills") {
    return [
      ...all<Rel>(`SELECT 'vendor_payments' entity, id, number, 'Payment' kind, date, amount, status FROM vendor_payments WHERE company_id=? AND bill_id=?`, companyId, id),
      ...all<Rel>(`SELECT 'purchase_returns' entity, id, number, 'Purchase return' kind, date, total amount, status FROM purchase_returns WHERE company_id=? AND bill_id=?`, companyId, id),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }
  if (entity === "pos_sales") {
    return all<Rel>(`SELECT 'pos_returns' entity, id, number, 'Refund' kind, date, total amount, status FROM pos_returns WHERE company_id=? AND sale_id=? ORDER BY date, id`, companyId, id);
  }
  return [];
}
