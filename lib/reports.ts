import { all, get } from "./db";
import { irisPurchases, irisSales } from "./iris";

type Row = Record<string, any>;
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface Col { key: string; label: string; kind?: "money" | "num" | "text" }
export interface Section { heading?: string; columns: Col[]; rows: Row[]; footer?: Row }
export interface Report {
  title: string;
  summary?: { label: string; value: number | string; kind?: "money" | "text"; tone?: "good" | "bad" }[];
  sections: Section[];
  note?: string;
  /** Sales tax return only: IRIS export downloads and anything IRIS would reject. */
  iris?: { salesUrl: string; purchasesUrl: string; salesLines: number; purchaseLines: number; problems: string[] };
}
export interface Range { from: string; to: string }

const M = (key: string, label: string): Col => ({ key, label, kind: "money" });
const T = (key: string, label: string): Col => ({ key, label, kind: "text" });
const N = (key: string, label: string): Col => ({ key, label, kind: "num" });

/** Debit/credit totals per account from posted journals. */
function balances(companyId: number, from: string | null, to: string): Row[] {
  return all(
    `SELECT a.id, a.code, a.name, a.type, COALESCE(SUM(l.debit),0) dr, COALESCE(SUM(l.credit),0) cr
       FROM accounts a
       LEFT JOIN journal_entries_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries j ON j.id = l.doc_id
      WHERE a.company_id = ? AND (j.id IS NULL OR (j.status='Posted' AND j.company_id=? AND j.date <= ? ${from ? "AND j.date >= ?" : ""}))
      GROUP BY a.id ORDER BY a.code`,
    companyId, companyId, to, ...(from ? [from] : []),
  ).map((r) => ({ ...r, dr: n(r.dr), cr: n(r.cr) }));
}

export function profitLoss(companyId: number, { from, to }: Range): Report {
  const b = balances(companyId, from, to);
  const income = b.filter((a) => a.type === "Income" && (a.dr || a.cr)).map((a) => ({ account: `${a.code} ${a.name}`, amount: r2(a.cr - a.dr) }));
  const expense = b.filter((a) => a.type === "Expense" && (a.dr || a.cr)).map((a) => ({ account: `${a.code} ${a.name}`, amount: r2(a.dr - a.cr) }));
  const ti = r2(income.reduce((s, x) => s + x.amount, 0));
  const te = r2(expense.reduce((s, x) => s + x.amount, 0));
  const cols = [T("account", "Account"), M("amount", "Amount")];
  return {
    title: "Profit & Loss",
    summary: [
      { label: "Total income", value: ti, kind: "money" },
      { label: "Total expenses", value: te, kind: "money" },
      { label: ti - te >= 0 ? "Net profit" : "Net loss", value: r2(ti - te), kind: "money", tone: ti - te >= 0 ? "good" : "bad" },
    ],
    sections: [
      { heading: "Income", columns: cols, rows: income, footer: { account: "Total income", amount: ti } },
      { heading: "Expenses", columns: cols, rows: expense, footer: { account: "Total expenses", amount: te } },
    ],
  };
}

export function balanceSheet(companyId: number, { to }: Range): Report {
  const b = balances(companyId, null, to);
  const pick = (type: string, sign: 1 | -1) =>
    b.filter((a) => a.type === type && (a.dr || a.cr)).map((a) => ({ account: `${a.code} ${a.name}`, amount: r2(sign * (a.dr - a.cr)) }));
  const assets = pick("Asset", 1);
  const liabilities = pick("Liability", -1);
  const equity = pick("Equity", -1);
  const earnings = r2(
    b.filter((a) => a.type === "Income").reduce((s, a) => s + (a.cr - a.dr), 0) -
    b.filter((a) => a.type === "Expense").reduce((s, a) => s + (a.dr - a.cr), 0),
  );
  if (earnings) equity.push({ account: "Current earnings (unclosed)", amount: earnings });
  const sum = (x: { amount: number }[]) => r2(x.reduce((s, r) => s + r.amount, 0));
  const ta = sum(assets), tl = sum(liabilities), te = sum(equity);
  const cols = [T("account", "Account"), M("amount", "Amount")];
  return {
    title: `Balance Sheet as of ${to}`,
    summary: [
      { label: "Total assets", value: ta, kind: "money" },
      { label: "Liabilities + equity", value: r2(tl + te), kind: "money", tone: Math.abs(ta - tl - te) < 0.01 ? "good" : "bad" },
    ],
    sections: [
      { heading: "Assets", columns: cols, rows: assets, footer: { account: "Total assets", amount: ta } },
      { heading: "Liabilities", columns: cols, rows: liabilities, footer: { account: "Total liabilities", amount: tl } },
      { heading: "Equity", columns: cols, rows: equity, footer: { account: "Total equity", amount: te } },
    ],
  };
}

export function trialBalance(companyId: number, { to }: Range): Report {
  const b = balances(companyId, null, to).filter((a) => a.dr || a.cr);
  const rows = b.map((a) => {
    const net = r2(a.dr - a.cr);
    return { account: `${a.code} ${a.name}`, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
  });
  const td = r2(rows.reduce((s, r) => s + r.debit, 0));
  const tc = r2(rows.reduce((s, r) => s + r.credit, 0));
  return {
    title: `Trial Balance as of ${to}`,
    summary: [{ label: "Total debit", value: td, kind: "money" }, { label: "Total credit", value: tc, kind: "money", tone: Math.abs(td - tc) < 0.01 ? "good" : "bad" }],
    sections: [{ columns: [T("account", "Account"), T("type", "Type"), M("debit", "Debit"), M("credit", "Credit")], rows, footer: { account: "Total", debit: td, credit: tc } }],
  };
}

export function generalLedger(companyId: number, { from, to }: Range): Report {
  const rows = all(
    `SELECT j.date, j.number, a.code || ' ' || a.name account, COALESCE(l.memo, j.memo) memo, l.debit, l.credit
       FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
       JOIN accounts a ON a.id=l.account_id
      WHERE j.company_id=? AND j.status='Posted' AND j.date BETWEEN ? AND ?
      ORDER BY a.code, j.date, j.id LIMIT 2000`,
    companyId, from, to,
  );
  return {
    title: "General Ledger",
    note: rows.length === 2000 ? "Showing the first 2,000 lines. Narrow the date range to see more." : undefined,
    sections: [{ columns: [T("account", "Account"), T("date", "Date"), T("number", "Entry"), T("memo", "Memo"), M("debit", "Debit"), M("credit", "Credit")], rows }],
  };
}

export function cashFlow(companyId: number, { from, to }: Range): Report {
  const cashIds = all<Row>(`SELECT id FROM accounts WHERE company_id=? AND code IN ('1000','1010')`, companyId).map((a) => a.id);
  if (!cashIds.length) return { title: "Cash Flow", sections: [] };
  const ph = cashIds.map(() => "?").join(",");
  const opening = n(get<Row>(
    `SELECT COALESCE(SUM(l.debit-l.credit),0) v FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
      WHERE j.company_id=? AND j.status='Posted' AND j.date < ? AND l.account_id IN (${ph})`, companyId, from, ...cashIds)?.v);
  const months = all<Row>(
    `SELECT substr(j.date,1,7) month, COALESCE(SUM(l.debit),0) inflow, COALESCE(SUM(l.credit),0) outflow
       FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
      WHERE j.company_id=? AND j.status='Posted' AND j.date BETWEEN ? AND ? AND l.account_id IN (${ph})
      GROUP BY month ORDER BY month`, companyId, from, to, ...cashIds);
  let bal = opening;
  const rows = months.map((m) => {
    const open = bal;
    bal = r2(bal + n(m.inflow) - n(m.outflow));
    return { month: m.month, opening: r2(open), inflow: n(m.inflow), outflow: n(m.outflow), closing: bal };
  });
  return {
    title: "Cash Flow (Cash in Hand + Bank)",
    summary: [
      { label: "Opening cash", value: r2(opening), kind: "money" },
      { label: "Net movement", value: r2(bal - opening), kind: "money", tone: bal - opening >= 0 ? "good" : "bad" },
      { label: "Closing cash", value: r2(bal), kind: "money" },
    ],
    sections: [{ columns: [T("month", "Month"), M("opening", "Opening"), M("inflow", "Cash in"), M("outflow", "Cash out"), M("closing", "Closing")], rows }],
  };
}

export function budgetVsActual(companyId: number): Report {
  const rows = all<Row>(
    `SELECT b.period, a.code || ' ' || a.name account, a.type, b.amount budget,
            COALESCE((SELECT SUM(CASE WHEN a.type='Income' THEN l.credit-l.debit ELSE l.debit-l.credit END)
                        FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
                       WHERE l.account_id=b.account_id AND j.status='Posted' AND j.company_id=b.company_id
                         AND substr(j.date,1,7)=b.period),0) actual
       FROM budgets b JOIN accounts a ON a.id=b.account_id
      WHERE b.company_id=? ORDER BY b.period DESC, a.code`, companyId,
  ).map((r) => ({ ...r, budget: n(r.budget), actual: r2(n(r.actual)), variance: r2(n(r.budget) - n(r.actual)), used: n(r.budget) ? `${Math.round((n(r.actual) / n(r.budget)) * 100)}%` : "—" }));
  return {
    title: "Budget vs Actual",
    note: rows.length ? "Variance = budget − actual. For expense accounts a negative variance means over budget." : "No budgets yet. Add them under Financial Management → Budget Management.",
    sections: [{ columns: [T("period", "Month"), T("account", "Account"), M("budget", "Budget"), M("actual", "Actual"), M("variance", "Variance"), T("used", "Used")], rows }],
  };
}

export function inventoryReport(companyId: number): Report {
  const rows = all<Row>(
    `SELECT i.code, i.name, i.category, i.avg_cost, i.reorder_level, w.name warehouse, COALESCE(SUM(m.qty),0) qty
       FROM items i
       LEFT JOIN stock_moves m ON m.item_id=i.id
       LEFT JOIN warehouses w ON w.id=m.warehouse_id
      WHERE i.company_id=? AND i.type<>'Service'
      GROUP BY i.id, m.warehouse_id ORDER BY i.code, w.name`, companyId,
  ).filter((r) => r.warehouse || true).map((r) => ({ ...r, qty: r2(n(r.qty)), value: r2(n(r.qty) * n(r.avg_cost)), warehouse: r.warehouse ?? "—" }));
  const total = r2(rows.reduce((s, r) => s + r.value, 0));
  const low = all<Row>(
    `SELECT i.code, i.name, i.reorder_level, COALESCE((SELECT SUM(qty) FROM stock_moves m WHERE m.item_id=i.id),0) qty
       FROM items i WHERE i.company_id=? AND i.type<>'Service' ORDER BY i.code`, companyId,
  ).filter((r) => n(r.qty) <= n(r.reorder_level)).map((r) => ({ ...r, qty: r2(n(r.qty)) }));
  return {
    title: "Inventory Report",
    summary: [{ label: "Stock value (avg cost)", value: total, kind: "money" }, { label: "Items at/below reorder level", value: low.length, kind: "text", tone: low.length ? "bad" : "good" }],
    sections: [
      { heading: "Stock by item and warehouse", columns: [T("code", "Code"), T("name", "Item"), T("category", "Category"), T("warehouse", "Warehouse"), N("qty", "Qty"), M("avg_cost", "Avg cost"), M("value", "Value")], rows, footer: { name: "Total", value: total } },
      { heading: "Low stock alerts", columns: [T("code", "Code"), T("name", "Item"), N("qty", "On hand"), N("reorder_level", "Reorder level")], rows: low },
    ],
  };
}

export function salesReport(companyId: number, { from, to }: Range): Report {
  const byCustomer = all<Row>(
    `SELECT COALESCE(c.name,'—') customer, COUNT(*) docs, SUM(i.total) total, SUM(COALESCE(i.credited,0)) credited, SUM(COALESCE(i.paid,0)) paid
       FROM sales_invoices i LEFT JOIN customers c ON c.id=i.party_id
      WHERE i.company_id=? AND i.status IN ('Posted','Partially Paid','Paid','Credited') AND i.date BETWEEN ? AND ?
      GROUP BY i.party_id ORDER BY total DESC`, companyId, from, to);
  const byItem = all<Row>(
    `SELECT it.name item, SUM(l.qty) qty, SUM(l.amount) amount FROM sales_invoices_lines l
       JOIN sales_invoices i ON i.id=l.doc_id JOIN items it ON it.id=l.item_id
      WHERE i.company_id=? AND i.status IN ('Posted','Partially Paid','Paid','Credited') AND i.date BETWEEN ? AND ?
      GROUP BY l.item_id ORDER BY amount DESC LIMIT 50`, companyId, from, to);
  const credits = all<Row>(
    `SELECT n.number, n.date, i.number invoice, COALESCE(c.name,'—') customer, n.reason, n.total
       FROM credit_notes n LEFT JOIN sales_invoices i ON i.id=n.invoice_id LEFT JOIN customers c ON c.id=n.party_id
      WHERE n.company_id=? AND n.status='Posted' AND n.date BETWEEN ? AND ? ORDER BY n.date, n.id`, companyId, from, to);
  const pos = get<Row>(`SELECT COUNT(*) c, COALESCE(SUM(total),0) t FROM pos_sales WHERE company_id=? AND date BETWEEN ? AND ?`, companyId, from, to)!;
  const posRefunds = all<Row>(
    `SELECT r.number, r.date, s.number invoice, COALESCE(r.customer_name,'Walk-in') customer, r.reason, r.total
       FROM pos_returns r LEFT JOIN pos_sales s ON s.id=r.sale_id
      WHERE r.company_id=? AND r.status='Posted' AND r.date BETWEEN ? AND ? ORDER BY r.date, r.id`, companyId, from, to);
  const debits = all<Row>(
    `SELECT d.number, d.date, i.number invoice, COALESCE(c.name,'—') customer, d.reason, d.total, d.fbr_status
       FROM sales_debit_notes d LEFT JOIN sales_invoices i ON i.id=d.invoice_id LEFT JOIN customers c ON c.id=d.party_id
      WHERE d.company_id=? AND d.status='Posted' AND d.date BETWEEN ? AND ? ORDER BY d.date, d.id`, companyId, from, to);
  const inv = r2(byCustomer.reduce((s, r) => s + n(r.total), 0));
  const cn = r2(credits.reduce((s, r) => s + n(r.total), 0));
  const pr = r2(posRefunds.reduce((s, r) => s + n(r.total), 0));
  const dn = r2(debits.reduce((s, r) => s + n(r.total), 0));
  return {
    title: "Sales Report",
    summary: [
      { label: "Invoiced + debit notes", value: r2(inv + dn), kind: "money" },
      { label: "POS sales", value: r2(n(pos.t)), kind: "money" },
      { label: "Credit notes + POS refunds", value: -r2(cn + pr), kind: "money", tone: cn + pr ? "bad" : undefined },
      { label: "Net sales", value: r2(inv + dn + n(pos.t) - cn - pr), kind: "money", tone: "good" },
    ],
    sections: [
      { heading: "By customer (invoices)", columns: [T("customer", "Customer"), N("docs", "Invoices"), M("total", "Total"), M("credited", "Credited"), M("paid", "Received")], rows: byCustomer },
      { heading: "By item (invoices)", columns: [T("item", "Item"), N("qty", "Qty sold"), M("amount", "Amount")], rows: byItem },
      { heading: "Credit notes (sales returns)", columns: [T("number", "Credit note"), T("date", "Date"), T("invoice", "Invoice"), T("customer", "Customer"), T("reason", "Reason"), M("total", "Amount")], rows: credits, footer: credits.length ? { number: "Total", total: cn } : undefined },
      { heading: "Debit notes (extra charges)", columns: [T("number", "Debit note"), T("date", "Date"), T("invoice", "Invoice"), T("customer", "Customer"), T("reason", "Reason"), T("fbr_status", "FBR"), M("total", "Amount")], rows: debits, footer: debits.length ? { number: "Total", total: dn } : undefined },
      { heading: "POS refunds", columns: [T("number", "Refund"), T("date", "Date"), T("invoice", "POS receipt"), T("customer", "Customer"), T("reason", "Reason"), M("total", "Amount")], rows: posRefunds, footer: posRefunds.length ? { number: "Total", total: pr } : undefined },
    ],
  };
}

export function purchaseReport(companyId: number, { from, to }: Range): Report {
  const byVendor = all<Row>(
    `SELECT COALESCE(v.name,'—') vendor, COUNT(*) docs, SUM(b.total) total, SUM(COALESCE(b.credited,0)) credited, SUM(COALESCE(b.paid,0)) paid
       FROM purchase_bills b LEFT JOIN vendors v ON v.id=b.party_id
      WHERE b.company_id=? AND b.status IN ('Posted','Partially Paid','Paid','Credited') AND b.date BETWEEN ? AND ?
      GROUP BY b.party_id ORDER BY total DESC`, companyId, from, to);
  const byItem = all<Row>(
    `SELECT it.name item, SUM(l.qty) qty, SUM(l.amount) amount FROM purchase_bills_lines l
       JOIN purchase_bills b ON b.id=l.doc_id JOIN items it ON it.id=l.item_id
      WHERE b.company_id=? AND b.status IN ('Posted','Partially Paid','Paid','Credited') AND b.date BETWEEN ? AND ?
      GROUP BY l.item_id ORDER BY amount DESC LIMIT 50`, companyId, from, to);
  const returns = all<Row>(
    `SELECT r.number, r.date, b.number bill, COALESCE(v.name,'—') vendor, r.reason, r.total
       FROM purchase_returns r LEFT JOIN purchase_bills b ON b.id=r.bill_id LEFT JOIN vendors v ON v.id=r.party_id
      WHERE r.company_id=? AND r.status='Posted' AND r.date BETWEEN ? AND ? ORDER BY r.date, r.id`, companyId, from, to);
  const gross = r2(byVendor.reduce((s, r) => s + n(r.total), 0));
  const ret = r2(returns.reduce((s, r) => s + n(r.total), 0));
  return {
    title: "Purchase Report",
    summary: [
      { label: "Total purchases", value: gross, kind: "money" },
      { label: "Purchase returns", value: -ret, kind: "money" },
      { label: "Net purchases", value: r2(gross - ret), kind: "money" },
    ],
    sections: [
      { heading: "By vendor", columns: [T("vendor", "Vendor"), N("docs", "Bills"), M("total", "Total"), M("credited", "Returned"), M("paid", "Paid")], rows: byVendor },
      { heading: "By item", columns: [T("item", "Item"), N("qty", "Qty bought"), M("amount", "Amount")], rows: byItem },
      { heading: "Purchase returns (debit notes)", columns: [T("number", "Debit note"), T("date", "Date"), T("bill", "Bill"), T("vendor", "Vendor"), T("reason", "Reason"), M("total", "Amount")], rows: returns, footer: returns.length ? { number: "Total", total: ret } : undefined },
    ],
  };
}

function aging(docs: Row[], asOf: string, partyKey: string) {
  const asOfMs = Date.parse(asOf);
  const rows = docs.map((d) => {
    const base = Date.parse(d.due_date || d.date);
    const days = Math.max(0, Math.floor((asOfMs - base) / 86400000));
    const out = Math.max(r2(n(d.total) + n(d.debited) - n(d.st_withheld) - n(d.debit_withheld) - n(d.paid) - n(d.credited)), 0);
    const bucket = days === 0 ? "current" : days <= 30 ? "d30" : days <= 60 ? "d60" : days <= 90 ? "d90" : "d90p";
    return { party: d[partyKey], number: d.number, due_date: d.due_date || d.date, days, outstanding: out, current: 0, d30: 0, d60: 0, d90: 0, d90p: 0, [bucket]: out };
  });
  const sum = (k: string) => r2(rows.reduce((s, r: Row) => s + n(r[k]), 0));
  return {
    rows,
    footer: { party: "Total", outstanding: sum("outstanding"), current: sum("current"), d30: sum("d30"), d60: sum("d60"), d90: sum("d90"), d90p: sum("d90p") },
  };
}

const agingCols = (partyLabel: string): Col[] => [
  T("party", partyLabel), T("number", "Document"), T("due_date", "Due"), N("days", "Days overdue"),
  M("outstanding", "Outstanding"), M("current", "Not due"), M("d30", "1–30"), M("d60", "31–60"), M("d90", "61–90"), M("d90p", "90+"),
];

export function receivables(companyId: number, { to }: Range): Report {
  const docs = all<Row>(
    `SELECT i.number, i.date, i.due_date, i.total, COALESCE(i.debited,0) debited, COALESCE(i.st_withheld,0) st_withheld, COALESCE(i.debit_withheld,0) debit_withheld, COALESCE(i.paid,0) paid, COALESCE(i.credited,0) credited, c.name customer
       FROM sales_invoices i LEFT JOIN customers c ON c.id=i.party_id
      WHERE i.company_id=? AND i.status IN ('Posted','Partially Paid') ORDER BY COALESCE(i.due_date,i.date)`, companyId);
  const a = aging(docs, to, "customer");
  return {
    title: `Receivables Aging as of ${to}`,
    summary: [{ label: "Total outstanding", value: a.footer.outstanding, kind: "money" }, { label: "Over 30 days", value: r2(a.footer.d60 + a.footer.d90 + a.footer.d90p), kind: "money", tone: "bad" }],
    sections: [{ columns: agingCols("Customer"), rows: a.rows, footer: a.footer }],
  };
}

export function payables(companyId: number, { to }: Range): Report {
  const docs = all<Row>(
    `SELECT b.number, b.date, b.due_date, b.total, COALESCE(b.paid,0) paid, COALESCE(b.credited,0) credited, v.name vendor
       FROM purchase_bills b LEFT JOIN vendors v ON v.id=b.party_id
      WHERE b.company_id=? AND b.status IN ('Posted','Partially Paid') ORDER BY COALESCE(b.due_date,b.date)`, companyId);
  const a = aging(docs, to, "vendor");
  return {
    title: `Payables Aging as of ${to}`,
    summary: [{ label: "Total payable", value: a.footer.outstanding, kind: "money" }],
    sections: [{ columns: agingCols("Vendor"), rows: a.rows, footer: a.footer }],
  };
}

export function outletComparison(companyId: number, { from, to }: Range): Report {
  const rows = all<Row>(
    `SELECT w.name outlet, COUNT(p.id) sales, COALESCE(SUM(p.total),0) total, COALESCE(SUM(p.discount),0) discount,
            (SELECT COALESCE(SUM(r.total),0) FROM pos_returns r WHERE r.company_id=w.company_id AND r.warehouse_id=w.id AND r.status='Posted' AND r.date BETWEEN ? AND ?) refunds
       FROM warehouses w LEFT JOIN pos_sales p ON p.warehouse_id=w.id AND p.date BETWEEN ? AND ?
      WHERE w.company_id=? AND w.type='Outlet' GROUP BY w.id ORDER BY total DESC`, from, to, from, to, companyId,
  ).map((r) => {
    const stock = n(get<Row>(
      `SELECT COALESCE(SUM(m.qty*i.avg_cost),0) v FROM stock_moves m JOIN items i ON i.id=m.item_id WHERE m.company_id=? AND m.warehouse_id=(SELECT id FROM warehouses WHERE company_id=? AND name=? AND type='Outlet' LIMIT 1)`,
      companyId, companyId, r.outlet)?.v);
    return { ...r, total: r2(n(r.total)), refunds: r2(n(r.refunds)), net: r2(n(r.total) - n(r.refunds)), avg: r.sales ? r2(n(r.total) / r.sales) : 0, stock: r2(stock) };
  });
  return {
    title: "Outlet Comparison (POS)",
    sections: [{ columns: [T("outlet", "Outlet"), N("sales", "Sales count"), M("total", "Sales total"), M("refunds", "Refunds"), M("net", "Net sales"), M("avg", "Average ticket"), M("discount", "Discounts"), M("stock", "Stock value")], rows }],
    note: rows.length ? undefined : "No outlets yet. Create outlets under POS → Multi Outlet Setup.",
  };
}

/** Net credit movement (credit − debit) on an account in a period, from posted journals. */
function accountMovement(companyId: number, code: string, from: string, to: string): number {
  return r2(n(get<Row>(
    `SELECT COALESCE(SUM(l.credit - l.debit),0) v FROM journal_entries_lines l
       JOIN journal_entries j ON j.id=l.doc_id JOIN accounts a ON a.id=l.account_id
      WHERE j.company_id=? AND j.status='Posted' AND a.code=? AND j.date BETWEEN ? AND ?`,
    companyId, code, from, to)?.v));
}

/**
 * Working papers for the monthly sales tax return: output tax (sales register), input tax
 * (purchase register) and the net payable, cross-checked against the ledger.
 */
export function salesTaxReturn(companyId: number, { from, to }: Range): Report {
  const live = `('Posted','Partially Paid','Paid','Credited')`;
  const salesCols = `COALESCE(c.ntn,'') ntn, COALESCE(c.name,'—') party, COALESCE(c.registration_type,'') reg`;
  const amounts = (sign: 1 | -1, t: string) =>
    `${sign}*(${t}.subtotal-${t}.discount) value, ${sign}*${t}.tax_amount st, ${sign}*COALESCE(${t}.further_tax,0) further,
     ${sign}*COALESCE(${t}.extra_tax,0) extra, ${sign}*COALESCE(${t}.fed_amount,0) fed, ${sign}*COALESCE(${t}.st_withheld,0) wh`;
  const sales = [
    ...all<Row>(`SELECT i.date, 'Invoice' type, i.number, COALESCE(i.fbr_invoice_no,'') fbr, ${salesCols}, ${amounts(1, "i")}
                   FROM sales_invoices i LEFT JOIN customers c ON c.id=i.party_id
                  WHERE i.company_id=? AND i.status IN ${live} AND i.date BETWEEN ? AND ?`, companyId, from, to),
    ...all<Row>(`SELECT d.date, 'Debit note' type, d.number, COALESCE(d.fbr_invoice_no,'') fbr, ${salesCols}, ${amounts(1, "d")}
                   FROM sales_debit_notes d LEFT JOIN customers c ON c.id=d.party_id
                  WHERE d.company_id=? AND d.status='Posted' AND d.date BETWEEN ? AND ?`, companyId, from, to),
    ...all<Row>(`SELECT n.date, 'Credit note' type, n.number, '' fbr, ${salesCols}, ${amounts(-1, "n")}
                   FROM credit_notes n LEFT JOIN customers c ON c.id=n.party_id
                  WHERE n.company_id=? AND n.status='Posted' AND n.date BETWEEN ? AND ?`, companyId, from, to),
    // POS: one line per day (walk-in customers, unregistered).
    ...all<Row>(`SELECT date, 'POS sales' type, COUNT(*) || ' receipt(s)' number, '' fbr, '' ntn, 'Walk-in customers' party, 'Unregistered' reg,
                        SUM(subtotal-discount) value, SUM(tax_amount) st, 0 further, 0 extra, 0 fed, 0 wh
                   FROM pos_sales WHERE company_id=? AND date BETWEEN ? AND ? GROUP BY date`, companyId, from, to),
    ...all<Row>(`SELECT date, 'POS refunds' type, COUNT(*) || ' refund(s)' number, '' fbr, '' ntn, 'Walk-in customers' party, 'Unregistered' reg,
                        -SUM(subtotal-discount) value, -SUM(tax_amount) st, 0 further, 0 extra, 0 fed, 0 wh
                   FROM pos_returns WHERE company_id=? AND status='Posted' AND date BETWEEN ? AND ? GROUP BY date`, companyId, from, to),
  ].map((r): Row => ({ ...r, value: r2(n(r.value)), st: r2(n(r.st)), further: r2(n(r.further)), extra: r2(n(r.extra)), fed: r2(n(r.fed)), wh: r2(n(r.wh)) }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.number).localeCompare(String(b.number)));

  const purchases = [
    ...all<Row>(`SELECT b.date, 'Bill' type, b.number, COALESCE(b.vendor_ref,'') ref, COALESCE(v.ntn,'') ntn, COALESCE(v.name,'—') party,
                        b.subtotal-b.discount value, b.tax_amount st
                   FROM purchase_bills b LEFT JOIN vendors v ON v.id=b.party_id
                  WHERE b.company_id=? AND b.status IN ${live} AND b.date BETWEEN ? AND ?`, companyId, from, to),
    ...all<Row>(`SELECT r.date, 'Purchase return' type, r.number, '' ref, COALESCE(v.ntn,'') ntn, COALESCE(v.name,'—') party,
                        -(r.subtotal-r.discount) value, -r.tax_amount st
                   FROM purchase_returns r LEFT JOIN vendors v ON v.id=r.party_id
                  WHERE r.company_id=? AND r.status='Posted' AND r.date BETWEEN ? AND ?`, companyId, from, to),
  ].map((r): Row => ({ ...r, value: r2(n(r.value)), st: r2(n(r.st)) }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.number).localeCompare(String(b.number)));

  const sum = (rows: Row[], k: string) => r2(rows.reduce((s, r) => s + n(r[k]), 0));
  const out = { value: sum(sales, "value"), st: sum(sales, "st"), further: sum(sales, "further"), extra: sum(sales, "extra"), fed: sum(sales, "fed"), wh: sum(sales, "wh") };
  const inp = { value: sum(purchases, "value"), st: sum(purchases, "st") };
  const net = r2(out.st + out.further + out.extra - out.wh - inp.st);

  // The same documents post to these accounts, so the movements should agree (manual journals aside).
  const ledgerTax = accountMovement(companyId, "2100", from, to);
  const ledgerFed = accountMovement(companyId, "2110", from, to);
  const taxOk = Math.abs(ledgerTax - net) < 0.01;
  const fedOk = Math.abs(ledgerFed - out.fed) < 0.01;

  const summary = [
    { line: "Output sales tax on sales", amount: out.st },
    { line: "Further tax (supplies to unregistered buyers)", amount: out.further },
    { line: "Extra tax", amount: out.extra },
    { line: "Less: sales tax withheld at source by customers", amount: -out.wh },
    { line: "Less: input tax on purchases", amount: -inp.st },
    { line: net >= 0 ? "Net sales tax payable" : "Excess input tax (carry forward)", amount: net },
    { line: "FED payable", amount: out.fed },
    { line: `Ledger check: Sales Tax (Payable) moved ${r2(ledgerTax).toFixed(2)} — ${taxOk ? "matches" : `DIFFERS by ${r2(ledgerTax - net).toFixed(2)}`}`, amount: ledgerTax },
    { line: `Ledger check: FED Payable moved ${r2(ledgerFed).toFixed(2)} — ${fedOk ? "matches" : `DIFFERS by ${r2(ledgerFed - out.fed).toFixed(2)}`}`, amount: ledgerFed },
  ];

  const irisS = irisSales(companyId, from, to);
  const irisP = irisPurchases(companyId, from, to);
  const qs = `from=${from}&to=${to}`;

  return {
    title: `Sales Tax Return ${from} to ${to}`,
    iris: {
      salesUrl: `/api/iris/sales?${qs}`, purchasesUrl: `/api/iris/purchases?${qs}`,
      salesLines: irisS.rows.length, purchaseLines: irisP.rows.length,
      problems: [...new Set([...irisS.problems, ...irisP.problems])],
    },
    summary: [
      { label: "Output tax (incl. further & extra)", value: r2(out.st + out.further + out.extra), kind: "money" },
      { label: "Input tax", value: inp.st, kind: "money" },
      { label: net >= 0 ? "Net sales tax payable" : "Carry forward", value: net, kind: "money", tone: taxOk && fedOk ? "good" : "bad" },
    ],
    note: `Working papers to help file the return on IRIS; check them before filing. Input tax is listed as recorded: it does not check whether each claim is admissible (e.g. supplier active, within the claim period). ${taxOk && fedOk ? "Totals agree with the ledger." : "The ledger differs from these documents: look for manual journal entries on accounts 2100/2110, or documents cancelled in a different period."}`,
    sections: [
      { heading: "Summary", columns: [T("line", "Item"), M("amount", "Amount")], rows: summary },
      {
        heading: "Sales (output tax)",
        columns: [T("date", "Date"), T("type", "Type"), T("number", "Document"), T("fbr", "FBR number"), T("ntn", "Buyer NTN/CNIC"), T("party", "Buyer"), T("reg", "Registration"),
          M("value", "Value excl. tax"), M("st", "Sales tax"), M("further", "Further tax"), M("extra", "Extra tax"), M("fed", "FED"), M("wh", "ST withheld")],
        rows: sales,
        footer: sales.length ? { date: "Total", value: out.value, st: out.st, further: out.further, extra: out.extra, fed: out.fed, wh: out.wh } : undefined,
      },
      {
        heading: "Purchases (input tax)",
        columns: [T("date", "Date"), T("type", "Type"), T("number", "Document"), T("ref", "Vendor invoice no."), T("ntn", "Vendor NTN"), T("party", "Vendor"), M("value", "Value excl. tax"), M("st", "Sales tax")],
        rows: purchases,
        footer: purchases.length ? { date: "Total", value: inp.value, st: inp.st } : undefined,
      },
    ],
  };
}

export function buildReport(key: string, companyId: number, range: Range): Report | null {
  switch (key) {
    case "profit-loss": return profitLoss(companyId, range);
    case "balance-sheet": return balanceSheet(companyId, range);
    case "trial-balance": return trialBalance(companyId, range);
    case "general-ledger": return generalLedger(companyId, range);
    case "cash-flow": return cashFlow(companyId, range);
    case "budget-vs-actual": return budgetVsActual(companyId);
    case "inventory": return inventoryReport(companyId);
    case "sales": return salesReport(companyId, range);
    case "purchases": return purchaseReport(companyId, range);
    case "receivables": return receivables(companyId, range);
    case "payables": return payables(companyId, range);
    case "outlets": return outletComparison(companyId, range);
    case "sales-tax": return salesTaxReturn(companyId, range);
    default: return null;
  }
}
