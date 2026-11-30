import Link from "next/link";
import { all, get } from "@/lib/db";
import { plain } from "@/lib/format";
import { num } from "@/lib/crud";
import { buildPayload, fbrLog, fbrSettings, isFbrDoc } from "@/lib/fbr";
import { fbrSend } from "@/lib/actions";
import { bankLines, reconciliationStatement } from "@/lib/bankrec";
import BankTickForm from "@/components/BankTickForm";

type Row = Record<string, any>;

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="card p-5"><h2 className="mb-3 font-semibold">{title}</h2>{children}</section>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div><div className="text-xs uppercase tracking-wide text-slate-500">{label}</div><div className="text-lg font-semibold">{value}</div></div>;
}

export default function Panel({ kind, companyId, row, canAct = true, entity = "sales_invoices" }: { kind: string; companyId: number; row: Row; canAct?: boolean; entity?: string }) {
  if (kind === "fbr") {
    const st = fbrSettings(companyId);
    const doc = isFbrDoc(entity) ? entity : "sales_invoices";
    const word = doc === "sales_debit_notes" ? "debit note" : "invoice";
    const accepted = row.fbr_status === "Accepted";
    if (row.status === "Cancelled" && !accepted) {
      return <Box title="FBR digital invoicing"><p className="text-sm text-slate-600">This {word} is cancelled, so it will not be sent to FBR.</p></Box>;
    }
    const problems: string[] = accepted ? [] : buildPayload(companyId, row.id, doc).problems;
    const log = fbrLog(companyId, row.id, doc);
    const send = (action: "validate" | "post", label: string, primary: boolean, disabled: boolean) => (
      <form action={fbrSend}>
        <input type="hidden" name="__id" value={row.id} />
        <input type="hidden" name="__action" value={action} />
        <input type="hidden" name="__doc" value={doc} />
        <button className={`btn ${primary ? "btn-primary" : ""}`} disabled={disabled}>{label}</button>
      </form>
    );
    return (
      <Box title="FBR digital invoicing">
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span className={`badge ${accepted ? "!bg-teal-100 !text-teal-800" : row.fbr_status === "Rejected" ? "!bg-red-100 !text-red-700" : ""}`}>{row.fbr_status}</span>
          <span className="badge">{st.env === "production" ? "Production" : "Sandbox"}</span>
          {row.fbr_invoice_no && <span>FBR number: <strong className="font-mono">{row.fbr_invoice_no}</strong></span>}
        </div>
        {!st.hasToken && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-800">No FBR token saved yet. An administrator can add it under <Link className="underline" href="/settings">Settings</Link>.</p>}
        {row.fbr_error && !accepted && <p className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">FBR said: {row.fbr_error}</p>}
        {problems.length > 0 && (
          <div className="mb-3 rounded bg-amber-50 p-3 text-sm text-amber-900">
            <div className="mb-1 font-medium">Fix before sending:</div>
            <ul className="list-disc pl-5">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          </div>
        )}
        {!accepted && !canAct && <p className="mb-3 text-sm text-slate-500">Only users with full Sales access can send documents to FBR.</p>}
        {!accepted && canAct && (
          <div className="mb-4 flex flex-wrap gap-2">
            {send("validate", "Check with FBR", false, !st.hasToken || problems.length > 0)}
            {send("post", st.env === "production" ? "Submit to FBR (production)" : "Submit to FBR (sandbox)", true, !st.hasToken || problems.length > 0)}
          </div>
        )}
        {accepted && <p className="mb-3 text-sm text-slate-600">Accepted by FBR on {row.fbr_submitted_at}. The {word} is locked; print it to show the QR code.</p>}
        {log.length > 0 && (
          <table className="tbl"><thead><tr><th>When</th><th>Action</th><th>Env</th><th>HTTP</th><th>Result</th></tr></thead>
            <tbody>{log.map((l) => <tr key={l.id}><td>{l.created_at}</td><td>{l.action}</td><td>{l.env}</td><td>{l.http_status ?? "—"}</td><td className={l.ok ? "text-teal-700" : "text-red-700"}>{l.message}</td></tr>)}</tbody></table>
        )}
      </Box>
    );
  }
  if (kind === "bankrec") {
    const lines = bankLines(companyId, row.id);
    const st = reconciliationStatement(companyId, row.id);
    const editable = canAct && row.status === "Draft";
    return (
      <>
        <Box title={row.status === "Draft" ? "Tick the items that appear on your bank statement" : "Items cleared on this statement"}>
          <BankTickForm recId={row.id} lines={row.status === "Draft" ? lines : lines.filter((l) => l.ticked)}
            opening={num(row.opening_balance)} statement={num(row.statement_balance)} editable={editable} />
          {row.status === "Draft" && <p className="mt-3 text-xs text-slate-500">
            Missing bank charges, profit or direct debits? Record them first (a manual journal entry to this account), then tick them here.
            Save your ticks, then press Complete reconciliation when the difference is 0.
          </p>}
        </Box>
        {st && (
          <Box title={`Bank reconciliation statement as of ${row.statement_date}`}>
            <table className="tbl max-w-xl">
              <tbody>
                <tr><td>Balance as per books</td><td className="text-right tabular-nums">{plain(st.book)}</td></tr>
                <tr><td>Less: deposits not yet shown by the bank</td><td className="text-right tabular-nums">− {plain(st.inTransit)}</td></tr>
                <tr><td>Add: payments / cheques not yet presented</td><td className="text-right tabular-nums">+ {plain(st.unpresented)}</td></tr>
                <tr className="font-semibold"><td>Balance as per bank (calculated)</td><td className="text-right tabular-nums">{plain(st.perBank)}</td></tr>
                <tr><td>Balance on the bank statement</td><td className="text-right tabular-nums">{plain(st.statement)}</td></tr>
                <tr className={Math.abs(st.difference) < 0.005 ? "text-teal-700" : "text-red-600"}><td>Unexplained difference</td><td className="text-right tabular-nums">{plain(st.difference)}</td></tr>
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Based on saved ticks.</p>
          </Box>
        )}
      </>
    );
  }
  if (kind === "customer") {
    const inv = all<Row>(`SELECT id, number, date, due_date, total + COALESCE(debited,0) - COALESCE(st_withheld,0) - COALESCE(debit_withheld,0) total, paid, credited, status FROM sales_invoices WHERE company_id=? AND party_id=? ORDER BY id DESC LIMIT 20`, companyId, row.id);
    const open = num(get<Row>(`SELECT SUM(MAX(total+COALESCE(debited,0)-COALESCE(st_withheld,0)-COALESCE(debit_withheld,0)-COALESCE(paid,0)-COALESCE(credited,0),0)) v FROM sales_invoices WHERE company_id=? AND party_id=? AND status IN ('Posted','Partially Paid')`, companyId, row.id)?.v);
    return (
      <Box title="Account summary">
        <div className="mb-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Stat label="Outstanding" value={plain(open)} />
          <Stat label="Credit limit" value={plain(row.credit_limit)} />
          <Stat label="Invoices" value={String(inv.length)} />
        </div>
        {num(row.credit_limit) > 0 && open > num(row.credit_limit) && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-800">Outstanding balance is above the credit limit.</p>}
        <InvoiceTable rows={inv} base="sales_invoices" />
      </Box>
    );
  }
  if (kind === "vendor") {
    const bills = all<Row>(`SELECT id, number, date, due_date, total, paid, credited, status FROM purchase_bills WHERE company_id=? AND party_id=? ORDER BY id DESC LIMIT 20`, companyId, row.id);
    const open = num(get<Row>(`SELECT SUM(MAX(total-COALESCE(paid,0)-COALESCE(credited,0),0)) v FROM purchase_bills WHERE company_id=? AND party_id=? AND status IN ('Posted','Partially Paid')`, companyId, row.id)?.v);
    return (
      <Box title="Account summary">
        <div className="mb-4"><Stat label="We owe this vendor" value={plain(open)} /></div>
        <InvoiceTable rows={bills} base="purchase_bills" />
      </Box>
    );
  }
  if (kind === "item") {
    const stock = all<Row>(
      `SELECT w.name, COALESCE(SUM(m.qty),0) qty FROM warehouses w LEFT JOIN stock_moves m ON m.warehouse_id=w.id AND m.item_id=? WHERE w.company_id=? GROUP BY w.id ORDER BY w.name`,
      row.id, companyId,
    );
    const total = stock.reduce((s, w) => s + num(w.qty), 0);
    return (
      <Box title="Stock by warehouse">
        <div className="mb-3 grid grid-cols-3 gap-4">
          <Stat label="On hand" value={plain(total)} />
          <Stat label="Value (avg cost)" value={plain(total * num(row.avg_cost))} />
          <Stat label="Reorder level" value={plain(row.reorder_level)} />
        </div>
        {total <= num(row.reorder_level) && row.type !== "Service" && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-800">Stock is at or below the reorder level.</p>}
        <table className="tbl"><thead><tr><th>Warehouse / outlet</th><th className="text-right">Qty</th></tr></thead>
          <tbody>{stock.map((w) => <tr key={w.name}><td>{w.name}</td><td className="text-right">{plain(w.qty)}</td></tr>)}</tbody></table>
      </Box>
    );
  }
  if (kind === "production") {
    const bom = get<Row>(`SELECT * FROM boms WHERE id=? AND company_id=?`, row.bom_id, companyId);
    if (!bom) return null;
    const comps = all<Row>(
      `SELECT i.name, i.avg_cost, l.qty FROM boms_lines l JOIN items i ON i.id=l.item_id WHERE l.doc_id=?`, bom.id,
    );
    const factor = num(row.qty) / Math.max(num(bom.output_qty), 0.0001);
    const est = comps.reduce((s, c) => s + c.qty * factor * num(c.avg_cost), 0);
    return (
      <Box title={row.status === "Completed" ? "Job costing (actual)" : "Job costing (estimate at current average cost)"}>
        <div className="mb-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Material" value={plain(row.status === "Completed" ? row.material_cost : est)} />
          <Stat label="Labor" value={plain(row.labor_cost)} />
          <Stat label="Overhead" value={plain(row.overhead_cost)} />
          <Stat label="Cost / unit" value={plain(row.status === "Completed" ? row.unit_cost : (est + num(row.labor_cost) + num(row.overhead_cost)) / Math.max(num(row.qty), 1))} />
        </div>
        <table className="tbl"><thead><tr><th>Component</th><th className="text-right">Qty needed</th></tr></thead>
          <tbody>{comps.map((c) => <tr key={c.name}><td>{c.name}</td><td className="text-right">{plain(c.qty * factor)}</td></tr>)}</tbody></table>
      </Box>
    );
  }
  if (kind === "project") {
    const boq = get<Row>(`SELECT COALESCE(SUM(amount),0) v FROM boq_items WHERE company_id=? AND project_id=?`, companyId, row.id)!.v;
    const time = get<Row>(`SELECT COALESCE(SUM(cost),0) v, COALESCE(SUM(hours),0) h FROM time_entries WHERE company_id=? AND project_id=?`, companyId, row.id)!;
    const exp = get<Row>(`SELECT COALESCE(SUM(amount),0) v FROM project_expenses WHERE company_id=? AND project_id=?`, companyId, row.id)!.v;
    const tasks = all<Row>(`SELECT title, status, progress, due_date FROM tasks WHERE company_id=? AND project_id=? ORDER BY due_date`, companyId, row.id);
    const actual = num(time.v) + num(exp);
    const progress = tasks.length ? tasks.reduce((s, t) => s + num(t.progress), 0) / tasks.length : 0;
    const over = actual > num(row.budget) && num(row.budget) > 0;
    return (
      <Box title="Project budgeting & progress">
        <div className="mb-3 grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Budget" value={plain(row.budget)} />
          <Stat label="BOQ value" value={plain(boq)} />
          <Stat label={`Labor (${plain(time.h)} h)`} value={plain(time.v)} />
          <Stat label="Expenses" value={plain(exp)} />
          <Stat label="Actual cost" value={plain(actual)} />
        </div>
        {over && <p className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">Actual cost is over budget by {plain(actual - num(row.budget))}.</p>}
        <p className="mb-2 text-sm">Task progress: <strong>{progress.toFixed(0)}%</strong></p>
        <div className="mb-4 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-teal-600" style={{ width: `${Math.min(progress, 100)}%` }} /></div>
        {tasks.length > 0 && (
          <table className="tbl"><thead><tr><th>Task</th><th>Due</th><th>Status</th><th className="text-right">%</th></tr></thead>
            <tbody>{tasks.map((t, i) => <tr key={i}><td>{t.title}</td><td>{t.due_date}</td><td><span className="badge">{t.status}</span></td><td className="text-right">{t.progress}</td></tr>)}</tbody></table>
        )}
      </Box>
    );
  }
  return null;
}

function InvoiceTable({ rows, base }: { rows: Row[]; base: string }) {
  if (!rows.length) return <p className="text-sm text-slate-500">No documents yet.</p>;
  return (
    <table className="tbl"><thead><tr><th>Number</th><th>Date</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Status</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}><td><Link className="text-teal-700 hover:underline" href={`/e/${base}/${r.id}`}>{r.number}</Link></td><td>{r.date}</td><td>{r.due_date}</td>
          <td className="text-right">{plain(r.total)}</td><td className="text-right">{plain(r.paid)}</td><td><span className="badge">{r.status}</span></td></tr>
      ))}</tbody></table>
  );
}
