// Business logic that connects the modules: stock movements, ledger
// journals, status changes and document conversions.
import { all, get, run, tx, nextNumber } from "./db";
import { entityOrThrow, getRow, num, SALES_TAX_DOCS } from "./crud";
import { tableOf, actionApplies } from "./schema";
import { computeTrade, type TradeLineInput } from "./trade";
import { today } from "./format";
import { refreshBankRec } from "./bankrec";

type Row = Record<string, any>;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const plainAmt = (n: number) => round2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// ---------------------------------------------------------------- accounts
const ACC = {
  cash: "1000", bank: "1010", ar: "1100", inventory: "1200", fixed: "1500", accdep: "1590",
  ap: "2000", tax: "2100", fed: "2110", salaries: "2200", deductions: "2210", reval: "3200",
  sales: "4000", salesReturns: "4100", gain: "4900", cogs: "5000", prodcost: "5200",
  salariesExp: "6000", depExp: "6100", generalExp: "6200", loss: "6900",
} as const;

const ACC_NAMES: Record<string, [string, string]> = {
  "1000": ["Cash in Hand", "Asset"], "1010": ["Bank Account", "Asset"], "1100": ["Accounts Receivable", "Asset"],
  "1200": ["Inventory", "Asset"], "1500": ["Fixed Assets", "Asset"], "1590": ["Accumulated Depreciation", "Asset"],
  "2000": ["Accounts Payable", "Liability"], "2100": ["Sales Tax (Payable)", "Liability"], "2110": ["FED Payable", "Liability"],
  "2200": ["Salaries Payable", "Liability"], "2210": ["Payroll Deductions Payable", "Liability"],
  "3200": ["Revaluation Surplus", "Equity"], "4000": ["Sales Revenue", "Income"], "4100": ["Sales Returns & Allowances", "Income"],
  "4900": ["Gain on Asset Disposal", "Income"],
  "5000": ["Cost of Goods Sold", "Expense"], "5200": ["Production Costs Absorbed", "Expense"],
  "6000": ["Salaries Expense", "Expense"], "6100": ["Depreciation Expense", "Expense"],
  "6200": ["General Expenses", "Expense"], "6900": ["Loss on Asset Disposal", "Expense"],
};

function accountId(companyId: number, code: string): number {
  const a = get<Row>(`SELECT id FROM accounts WHERE company_id=? AND code=?`, companyId, code);
  if (a) return a.id;
  const [name, type] = ACC_NAMES[code] ?? [`Account ${code}`, "Expense"];
  return run(`INSERT INTO accounts (company_id, code, name, type) VALUES (?,?,?,?)`, companyId, code, name, type).id;
}

interface JLine { code: string; debit?: number; credit?: number; memo?: string }

export function postJournal(companyId: number, j: { date: string; memo: string; source: string; sourceId?: number; lines: JLine[] }) {
  const lines = j.lines.filter((l) => round2(num(l.debit)) > 0 || round2(num(l.credit)) > 0);
  const dr = round2(lines.reduce((s, l) => s + num(l.debit), 0));
  const cr = round2(lines.reduce((s, l) => s + num(l.credit), 0));
  if (Math.abs(dr - cr) > 0.01) throw new Error(`Journal is not balanced (debit ${dr}, credit ${cr}).`);
  if (!lines.length) return null;
  const number = nextNumber(companyId, "journal_entries", "JE");
  const je = run(
    `INSERT INTO journal_entries (company_id, number, date, memo, source, status, total_debit, source_ref, source_id)
     VALUES (?,?,?,?,?,'Posted',?,?,?)`,
    companyId, number, j.date, j.memo, j.source, dr, j.source, j.sourceId ?? null,
  ).id;
  for (const l of lines) {
    run(
      `INSERT INTO journal_entries_lines (doc_id, account_id, debit, credit, memo) VALUES (?,?,?,?,?)`,
      je, accountId(companyId, l.code), round2(num(l.debit)), round2(num(l.credit)), l.memo ?? null,
    );
  }
  return je;
}

// ------------------------------------------------------------------- stock
export const isStockItem = (item: Row | undefined) => !!item && item.type !== "Service";

export function stockOnHand(companyId: number, itemId: number, warehouseId?: number | null): number {
  const r = warehouseId
    ? get<Row>(`SELECT COALESCE(SUM(qty),0) q FROM stock_moves WHERE company_id=? AND item_id=? AND warehouse_id=?`, companyId, itemId, warehouseId)
    : get<Row>(`SELECT COALESCE(SUM(qty),0) q FROM stock_moves WHERE company_id=? AND item_id=?`, companyId, itemId);
  return round2(num(r?.q));
}

export function defaultWarehouse(companyId: number): number {
  const w = get<Row>(`SELECT id FROM warehouses WHERE company_id=? AND type='Warehouse' ORDER BY id LIMIT 1`, companyId)
    ?? get<Row>(`SELECT id FROM warehouses WHERE company_id=? ORDER BY id LIMIT 1`, companyId);
  if (w) return w.id;
  return run(`INSERT INTO warehouses (company_id, name, type) VALUES (?,?,?)`, companyId, "Main Warehouse", "Warehouse").id;
}

/** Add stock; recalculates weighted-average cost. */
export function stockIn(companyId: number, p: { item: Row; warehouseId: number; qty: number; unitCost: number; date: string; refType: string; refId: number }) {
  const onHand = Math.max(stockOnHand(companyId, p.item.id), 0);
  const newQty = onHand + p.qty;
  const avg = newQty > 0 ? (onHand * num(p.item.avg_cost) + p.qty * p.unitCost) / newQty : p.unitCost;
  run(`UPDATE items SET avg_cost=? WHERE id=? AND company_id=?`, round2(avg), p.item.id, companyId);
  p.item.avg_cost = round2(avg);
  run(
    `INSERT INTO stock_moves (company_id,item_id,warehouse_id,qty,unit_cost,date,ref_type,ref_id) VALUES (?,?,?,?,?,?,?,?)`,
    companyId, p.item.id, p.warehouseId, p.qty, p.unitCost, p.date, p.refType, p.refId,
  );
}

/** Remove stock at average cost. Throws if stock is insufficient. Returns cost value removed. */
export function stockOut(companyId: number, p: { item: Row; warehouseId: number; qty: number; date: string; refType: string; refId: number }): number {
  const have = stockOnHand(companyId, p.item.id, p.warehouseId);
  if (have < p.qty - 1e-9) {
    throw new Error(`Insufficient stock for "${p.item.name}": need ${p.qty}, only ${have} available in the selected warehouse.`);
  }
  const cost = num(p.item.avg_cost);
  run(
    `INSERT INTO stock_moves (company_id,item_id,warehouse_id,qty,unit_cost,date,ref_type,ref_id) VALUES (?,?,?,?,?,?,?,?)`,
    companyId, p.item.id, p.warehouseId, -p.qty, cost, p.date, p.refType, p.refId,
  );
  return round2(cost * p.qty);
}

/** Sales tax plus further tax and extra tax (all owed to FBR as sales tax). */
const salesTaxTotal = (row: Row) => round2(num(row.tax_amount) + num(row.further_tax) + num(row.extra_tax));

const itemById = (companyId: number, id: number) => get<Row>(`SELECT * FROM items WHERE id=? AND company_id=?`, id, companyId);

// ------------------------------------------------------- generic doc helpers
function setStatus(table: string, companyId: number, id: number, status: string) {
  run(`UPDATE "${table}" SET status=? WHERE id=? AND company_id=?`, status, id, companyId);
}

function createLinked(companyId: number, fromKey: string, toKey: string, fromId: number, extra: Row = {}) {
  const from = entityOrThrow(fromKey);
  const to = entityOrThrow(toKey);
  const src = getRow(companyId, from, fromId)!;
  const number = nextNumber(companyId, to.key, to.numbered!);
  const cols = ["company_id", "number", "status", "party_id", "date", "due_date", "warehouse_id", "subtotal", "discount", "tax_amount", "total", "notes", "ref_doc"];
  const vals: unknown[] = [
    companyId, number, "Draft", src.row.party_id, today(), src.row.due_date ?? null,
    src.row.warehouse_id ?? extra.warehouse_id ?? null, src.row.subtotal, src.row.discount,
    src.row.tax_amount, src.row.total, src.row.notes, src.row.number,
  ];
  // Sales documents also carry further tax, FED and extra tax.
  const salesTaxes = SALES_TAX_DOCS.includes(to.key) && SALES_TAX_DOCS.includes(from.key);
  if (salesTaxes) {
    cols.push("further_tax", "fed_amount", "extra_tax", "st_withheld");
    vals.push(num(src.row.further_tax), num(src.row.fed_amount), num(src.row.extra_tax), num(src.row.st_withheld));
  }
  if (to.key === "sales_invoices") { cols.push("fbr_status"); vals.push("Not submitted"); }
  const newId = run(
    `INSERT INTO "${tableOf(to)}" (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...vals,
  ).id;
  for (const l of src.lines) {
    if (salesTaxes) {
      run(
        `INSERT INTO "${tableOf(to)}_lines" (doc_id,item_id,description,qty,rate,tax_percent,fed_percent,extra_percent,further_percent,withheld_percent,amount) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        newId, l.item_id, l.description, l.qty, l.rate, l.tax_percent ?? 0, num(l.fed_percent), num(l.extra_percent), num(l.further_percent), num(l.withheld_percent), l.amount,
      );
    } else {
      run(
        `INSERT INTO "${tableOf(to)}_lines" (doc_id,item_id,description,qty,rate,tax_percent,amount) VALUES (?,?,?,?,?,?,?)`,
        newId, l.item_id, l.description, l.qty, l.rate, l.tax_percent ?? 0, l.amount,
      );
    }
  }
  return newId;
}

// ----------------------------------------------- returns, credits, reversals

/** Remove stock at a given unit cost (purchase returns, undoing a receipt) and re-average the rest. */
export function stockOutAtCost(companyId: number, p: { item: Row; warehouseId: number; qty: number; unitCost: number; date: string; refType: string; refId: number }): number {
  const have = stockOnHand(companyId, p.item.id, p.warehouseId);
  if (have < p.qty - 1e-9) {
    throw new Error(`Insufficient stock for "${p.item.name}": need ${p.qty}, only ${have} available in that warehouse.`);
  }
  const onHand = Math.max(stockOnHand(companyId, p.item.id), 0);
  const remaining = onHand - p.qty;
  if (remaining > 1e-9) {
    const avg = Math.max((onHand * num(p.item.avg_cost) - p.qty * p.unitCost) / remaining, 0);
    run(`UPDATE items SET avg_cost=? WHERE id=? AND company_id=?`, round2(avg), p.item.id, companyId);
    p.item.avg_cost = round2(avg);
  }
  run(
    `INSERT INTO stock_moves (company_id,item_id,warehouse_id,qty,unit_cost,date,ref_type,ref_id) VALUES (?,?,?,?,?,?,?,?)`,
    companyId, p.item.id, p.warehouseId, -p.qty, p.unitCost, p.date, p.refType, p.refId,
  );
  return round2(p.qty * p.unitCost);
}

/** Undo every stock movement a document made, at the original unit costs. */
function reverseStockMoves(companyId: number, refType: string, refId: number, date: string) {
  const moves = all<Row>(`SELECT * FROM stock_moves WHERE company_id=? AND ref_type=? AND ref_id=? ORDER BY id`, companyId, refType, refId);
  for (const mv of moves) {
    const item = itemById(companyId, mv.item_id);
    if (!item) continue;
    const q = num(mv.qty);
    const args = { item, warehouseId: mv.warehouse_id, unitCost: num(mv.unit_cost), date, refType: `${refType}_cancel`, refId };
    if (q < 0) stockIn(companyId, { ...args, qty: -q });
    else if (q > 0) stockOutAtCost(companyId, { ...args, qty: q });
  }
}

/** Post an opposite entry for a journal and mark the original as reversed. Returns the new entry number. */
function reverseJournal(companyId: number, je: Row, date: string, sourceId: number | null): string {
  const lines = all<Row>(`SELECT account_id, debit, credit, memo FROM journal_entries_lines WHERE doc_id=? ORDER BY id`, je.id);
  const number = nextNumber(companyId, "journal_entries", "JE");
  const source = `Reversal of ${je.number}`;
  const id = run(
    `INSERT INTO journal_entries (company_id, number, date, memo, source, status, total_debit, source_ref, source_id)
     VALUES (?,?,?,?,?,'Posted',?,?,?)`,
    companyId, number, date, `Reversal of ${je.number}: ${je.memo ?? ""}`.trim(), source, num(je.total_debit), source, sourceId,
  ).id;
  for (const l of lines) {
    run(`INSERT INTO journal_entries_lines (doc_id, account_id, debit, credit, memo) VALUES (?,?,?,?,?)`, id, l.account_id, num(l.credit), num(l.debit), l.memo);
  }
  run(`UPDATE journal_entries SET reversed_by=? WHERE id=?`, number, je.id);
  return number;
}

/** Reverse all live journals a document posted (matched by its source label and id). */
function reverseDocJournals(companyId: number, sourceRef: string, sourceId: number, date: string) {
  const jes = all<Row>(
    `SELECT * FROM journal_entries WHERE company_id=? AND source_ref=? AND source_id=? AND status='Posted' AND reversed_by IS NULL ORDER BY id`,
    companyId, sourceRef, sourceId,
  );
  for (const je of jes) reverseJournal(companyId, je, date, sourceId);
}

/** Reversals are dated today, but never before the document itself. */
const reversalDate = (docDate: string) => (today() > String(docDate) ? today() : String(docDate));

/** Status of a posted invoice/bill from what has been paid and credited against it. */
function settleStatus(total: unknown, paid: unknown, credited: unknown): string {
  const open = round2(num(total) - num(paid) - num(credited));
  if (open <= 0.005) return num(paid) > 0.005 ? "Paid" : "Credited";
  return num(paid) > 0.005 ? "Partially Paid" : "Posted";
}

/** What the document is worth now: its total plus any debit notes (extra charges) on it. */
// Minus any sales tax the customer withholds at source (they pay that to FBR, not to us).
const grossOf = (doc: Row) => round2(num(doc.total) + num(doc.debited) - num(doc.st_withheld) - num(doc.debit_withheld));
const openBalance = (doc: Row) => Math.max(round2(grossOf(doc) - num(doc.paid) - num(doc.credited)), 0);

interface ReturnKind {
  key: "credit_notes" | "purchase_returns" | "pos_returns";
  srcTable: "sales_invoices" | "purchase_bills" | "pos_sales";
  link: "invoice_id" | "bill_id" | "sale_id";
  docWord: string;        // "invoice" / "bill" / "sale"
  prefix: string;         // document number prefix
  okStatuses: string[];   // source statuses that can still be returned against
}
const CREDIT: ReturnKind = { key: "credit_notes", srcTable: "sales_invoices", link: "invoice_id", docWord: "invoice", prefix: "CN", okStatuses: ["Posted", "Partially Paid", "Paid"] };
const PRET: ReturnKind = { key: "purchase_returns", srcTable: "purchase_bills", link: "bill_id", docWord: "bill", prefix: "DN", okStatuses: ["Posted", "Partially Paid", "Paid"] };
const POSR: ReturnKind = { key: "pos_returns", srcTable: "pos_sales", link: "sale_id", docWord: "sale", prefix: "RFD", okStatuses: ["Completed", "Partially Refunded"] };

/** POS sales charge one tax rate on the whole bill; recover it so refund lines are taxed the same way. */
const posTaxPercent = (sale: Row) => {
  const net = num(sale.subtotal) - num(sale.discount);
  return net > 0 ? Math.round((num(sale.tax_amount) / net) * 10000) / 100 : 0;
};

/** Item quantities on the source document minus quantities already returned on posted notes. */
function returnableQty(companyId: number, k: ReturnKind, srcId: number, excludeId: number) {
  const left = new Map<number, number>();
  for (const l of all<Row>(`SELECT item_id, qty FROM "${k.srcTable}_lines" WHERE doc_id=? AND item_id IS NOT NULL`, srcId)) {
    left.set(l.item_id, round2((left.get(l.item_id) ?? 0) + num(l.qty)));
  }
  const used = all<Row>(
    `SELECT l.item_id, SUM(l.qty) q FROM "${k.key}_lines" l JOIN "${k.key}" h ON h.id=l.doc_id
      WHERE h.company_id=? AND h."${k.link}"=? AND h.status='Posted' AND h.restock='Yes' AND h.id<>? AND l.item_id IS NOT NULL GROUP BY l.item_id`,
    companyId, srcId, excludeId,
  );
  for (const u of used) if (left.has(u.item_id)) left.set(u.item_id, round2(left.get(u.item_id)! - num(u.q)));
  return left;
}

/** Draft credit note / purchase return pre-filled with what is still returnable on the source document. */
function createReturnDoc(companyId: number, k: ReturnKind, src: { row: Row; lines: Row[] }): number {
  const left = returnableQty(companyId, k, src.row.id, 0);
  const posTax = k.key === "pos_returns" ? posTaxPercent(src.row) : null;
  const lines: Row[] = src.lines
    .map((l): Row => {
      const base = posTax === null ? { ...l } : { ...l, tax_percent: posTax };
      if (!l.item_id) return base;
      const q = Math.min(num(l.qty), Math.max(left.get(l.item_id) ?? 0, 0));
      left.set(l.item_id, round2((left.get(l.item_id) ?? 0) - q));
      return { ...base, qty: q };
    })
    .filter((l) => num(l.qty) > 0);
  if (!lines.length) throw new Error(`Everything on this ${k.docWord} has already been returned.`);
  const gross = round2(lines.reduce((s, l) => s + num(l.qty) * num(l.rate), 0));
  const discount = num(src.row.subtotal) > 0 ? round2((num(src.row.discount) * gross) / num(src.row.subtotal)) : 0;
  const t = computeTrade(lines as TradeLineInput[], discount);
  const number = nextNumber(companyId, k.key, k.prefix);
  const wh = src.row.warehouse_id ?? defaultWarehouse(companyId);
  const id = k.key === "pos_returns"
    ? run(
      `INSERT INTO pos_returns (company_id, number, sale_id, customer_name, date, reason, restock, warehouse_id, method, status, subtotal, discount, tax_amount, total)
       VALUES (?,?,?,?,?,?,?,?,?,'Draft',?,?,?,?)`,
      companyId, number, src.row.id, src.row.customer_name, today(), "Goods returned", "Yes", wh,
      ["Cash", "Card", "Bank"].includes(src.row.method) ? src.row.method : "Cash", t.subtotal, t.discount, t.tax, t.total,
    ).id
    : run(
      `INSERT INTO "${k.key}" (company_id, number, "${k.link}", party_id, date, reason, restock, warehouse_id, refund_from, status, subtotal, discount, tax_amount, total, refunded)
       VALUES (?,?,?,?,?,?,?,?,?,'Draft',?,?,?,?,0)`,
      companyId, number, src.row.id, src.row.party_id, today(), "Goods returned", "Yes", wh, "Bank", t.subtotal, t.discount, t.tax, t.total,
    ).id;
  const salesTaxes = k.key === "credit_notes";
  if (salesTaxes) run(`UPDATE credit_notes SET further_tax=?, fed_amount=?, extra_tax=?, st_withheld=? WHERE id=?`, t.further, t.fed, t.extra, t.withheld, id);
  lines.forEach((l, i) => {
    if (salesTaxes) {
      run(
        `INSERT INTO credit_notes_lines (doc_id,item_id,description,qty,rate,tax_percent,fed_percent,extra_percent,further_percent,withheld_percent,amount) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        id, l.item_id, l.description, l.qty, l.rate, l.tax_percent ?? 0, num(l.fed_percent), num(l.extra_percent), num(l.further_percent), num(l.withheld_percent), t.lines[i].amount,
      );
    } else {
      run(
        `INSERT INTO "${k.key}_lines" (doc_id,item_id,description,qty,rate,tax_percent,amount) VALUES (?,?,?,?,?,?,?)`,
        id, l.item_id, l.description, l.qty, l.rate, l.tax_percent ?? 0, t.lines[i].amount,
      );
    }
  });
  return id;
}

/** Checks shared by credit notes and purchase returns before posting. Returns the source document. */
function checkReturn(c: Ctx, k: ReturnKind): Row {
  requireLines(c);
  const src = get<Row>(`SELECT * FROM "${k.srcTable}" WHERE id=? AND company_id=?`, c.row[k.link], c.companyId);
  if (!src || !k.okStatuses.includes(src.status)) {
    throw new Error(k.key === "pos_returns" ? "This sale has already been fully refunded." : `The ${k.docWord} must be posted (and not cancelled or fully credited).`);
  }
  if (String(c.row.date) < String(src.date)) throw new Error(`The date cannot be before the ${k.docWord} date (${src.date}).`);
  const prior = num(get<Row>(
    `SELECT COALESCE(SUM(total),0) t FROM "${k.key}" WHERE company_id=? AND "${k.link}"=? AND status='Posted' AND id<>?`,
    c.companyId, src.id, c.id,
  )?.t);
  // Compared before withholding: note totals and invoice totals both include the full sales tax.
  const room = round2(num(src.total) + num(src.debited) - prior);
  // Per-line tax rounding can differ from the original by a paisa per line.
  const slack = 0.005 + 0.005 * c.lines.length;
  if (num(c.row.total) > room + slack) throw new Error(`This is more than the ${k.docWord} total. At most ${room.toFixed(2)} can still be ${k.key === "pos_returns" ? "refunded" : "credited"} on ${src.number}.`);
  const left = returnableQty(c.companyId, k, src.id, c.id);
  const want = new Map<number, number>();
  for (const l of c.lines) {
    if (!l.item_id) continue;
    if (!left.has(l.item_id)) {
      throw new Error(`"${itemById(c.companyId, l.item_id)?.name ?? "Item"}" is not on ${k.docWord} ${src.number}.`);
    }
    want.set(l.item_id, round2((want.get(l.item_id) ?? 0) + num(l.qty)));
  }
  if (c.row.restock === "Yes") {
    for (const [itemId, q] of want) {
      if (q > (left.get(itemId) ?? 0) + 1e-9) {
        throw new Error(`Only ${Math.max(left.get(itemId) ?? 0, 0)} of "${itemById(c.companyId, itemId)?.name ?? "item"}" can still be returned on ${src.number}.`);
      }
    }
  }
  return src;
}

// ------------------------------------------------------------ action router
export interface ActionResult { message: string; redirect?: string }

export function runAction(companyId: number, entityKey: string, id: number, action: string, extra: Row = {}): ActionResult {
  return tx(() => {
    const e = entityOrThrow(entityKey);
    const table = tableOf(e);
    const doc = getRow(companyId, e, id);
    if (!doc) throw new Error("Record not found.");
    const def = e.actions?.find((a) => a.key === action);
    if (!def) throw new Error("Unknown action.");
    if (def.from && !def.from.includes(doc.row.status)) throw new Error(`Not allowed while status is ${doc.row.status}.`);
    if (!actionApplies(def, doc.row)) throw new Error(`"${def.label}" is not available for this record.`);

    const fn = HANDLERS[`${entityKey}.${action}`];
    if (!fn) throw new Error("Action not implemented.");
    return fn({ companyId, e, table, id, row: doc.row, lines: doc.lines, extra });
  });
}

interface Ctx { companyId: number; e: any; table: string; id: number; row: Row; lines: Row[]; extra: Row }
type Handler = (c: Ctx) => ActionResult;

const simpleStatus = (status: string, message: string): Handler => (c) => {
  setStatus(c.table, c.companyId, c.id, status);
  return { message };
};

function requireLines(c: Ctx) {
  if (!c.lines.length) throw new Error("Add at least one line before posting.");
}

const HANDLERS: Record<string, Handler> = {
  // ---------------------------------------------------------------- CRM
  "leads.convert": (c) => {
    const cust = run(
      `INSERT INTO customers (company_id,name,phone,email,address,credit_limit) VALUES (?,?,?,?,?,0)`,
      c.companyId, c.row.company || c.row.name, c.row.phone, c.row.email, null,
    ).id;
    setStatus("leads", c.companyId, c.id, "Won");
    return { message: "Lead converted to customer.", redirect: `/e/customers/${cust}` };
  },

  // --------------------------------------------------------------- Sales
  "quotations.send": simpleStatus("Sent", "Marked as sent."),
  "quotations.reject": simpleStatus("Rejected", "Quotation rejected."),
  "quotations.convert": (c) => {
    requireLines(c);
    const so = createLinked(c.companyId, "quotations", "sales_orders", c.id);
    setStatus(c.table, c.companyId, c.id, "Converted");
    return { message: "Sales order created.", redirect: `/e/sales_orders/${so}` };
  },
  "sales_orders.confirm": simpleStatus("Confirmed", "Order confirmed."),
  "sales_orders.cancel": simpleStatus("Cancelled", "Order cancelled."),
  "sales_orders.convert": (c) => {
    requireLines(c);
    const inv = createLinked(c.companyId, "sales_orders", "sales_invoices", c.id, { warehouse_id: defaultWarehouse(c.companyId) });
    setStatus(c.table, c.companyId, c.id, "Invoiced");
    return { message: "Draft invoice created.", redirect: `/e/sales_invoices/${inv}` };
  },
  "sales_invoices.post": (c) => {
    requireLines(c);
    const wh = c.row.warehouse_id ?? defaultWarehouse(c.companyId);
    let cogs = 0;
    for (const l of c.lines) {
      const item = l.item_id ? itemById(c.companyId, l.item_id) : undefined;
      if (isStockItem(item)) {
        cogs += stockOut(c.companyId, { item: item!, warehouseId: wh, qty: num(l.qty), date: c.row.date, refType: "sales_invoices", refId: c.id });
      }
    }
    const net = round2(num(c.row.subtotal) - num(c.row.discount));
    postJournal(c.companyId, {
      date: c.row.date, memo: `Sales invoice ${c.row.number}`, source: `Invoice ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.ar, debit: round2(num(c.row.total) - num(c.row.st_withheld)) },
        { code: ACC.sales, credit: net },
        { code: ACC.tax, credit: round2(salesTaxTotal(c.row) - num(c.row.st_withheld)), memo: num(c.row.st_withheld) > 0 ? `Net of ${plainAmt(num(c.row.st_withheld))} withheld by customer` : undefined },
        { code: ACC.fed, credit: num(c.row.fed_amount), memo: "FED" },
        { code: ACC.cogs, debit: cogs },
        { code: ACC.inventory, credit: cogs },
      ],
    });
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: `Invoice ${c.row.number} posted.` };
  },
  "receipts.post": (c) => {
    const inv = get<Row>(`SELECT * FROM sales_invoices WHERE id=? AND company_id=?`, c.row.invoice_id, c.companyId);
    if (!inv || !["Posted", "Partially Paid"].includes(inv.status)) throw new Error("Invoice is not open for payment.");
    const amount = round2(num(c.row.amount));
    const due = openBalance(inv);
    if (amount > due + 0.005) throw new Error(`Amount exceeds the outstanding balance of ${due}.`);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Receipt ${c.row.number} for ${inv.number}`, source: `Receipt ${c.row.number}`, sourceId: c.id,
      lines: [{ code: c.row.method === "Cash" ? ACC.cash : ACC.bank, debit: amount }, { code: ACC.ar, credit: amount }],
    });
    const paid = round2(num(inv.paid) + amount);
    run(`UPDATE sales_invoices SET paid=?, status=? WHERE id=?`, paid, settleStatus(grossOf(inv), paid, inv.credited), inv.id);
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: "Receipt posted." };
  },
  "receipts.reverse": (c) => {
    const inv = get<Row>(`SELECT * FROM sales_invoices WHERE id=? AND company_id=?`, c.row.invoice_id, c.companyId);
    if (!inv) throw new Error("Invoice not found.");
    reverseDocJournals(c.companyId, `Receipt ${c.row.number}`, c.id, reversalDate(c.row.date));
    const paid = Math.max(round2(num(inv.paid) - num(c.row.amount)), 0);
    run(`UPDATE sales_invoices SET paid=?, status=? WHERE id=?`, paid, settleStatus(grossOf(inv), paid, inv.credited), inv.id);
    setStatus(c.table, c.companyId, c.id, "Reversed");
    return { message: `Receipt reversed. ${inv.number} is open again for ${plainAmt(openBalance({ ...inv, paid }))}.` };
  },
  "sales_invoices.credit": (c) => {
    const id = createReturnDoc(c.companyId, CREDIT, { row: c.row, lines: c.lines });
    return { message: "Draft credit note created. Adjust the quantities, then post it.", redirect: `/e/credit_notes/${id}` };
  },
  "sales_invoices.cancel": (c) => {
    if (num(c.row.paid) > 0 || num(c.row.credited) > 0 || num(c.row.debited) > 0) throw new Error("This invoice has payments, credit notes or debit notes. Reverse those first, or issue a credit note instead.");
    if (c.row.fbr_status === "Accepted") throw new Error("This invoice was accepted by FBR and cannot be cancelled. Issue a credit note instead.");
    const date = reversalDate(c.row.date);
    reverseDocJournals(c.companyId, `Invoice ${c.row.number}`, c.id, date);
    reverseStockMoves(c.companyId, "sales_invoices", c.id, date);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: `Invoice ${c.row.number} cancelled. Stock and ledger entries were reversed.` };
  },
  "credit_notes.post": (c) => {
    const inv = checkReturn(c, CREDIT);
    // What the customer is actually owed back: the total less tax they withheld at source.
    const total = round2(num(c.row.total) - num(c.row.st_withheld));
    const applied = Math.min(total, openBalance(inv));
    const refund = round2(total - applied);
    let costBack = 0;
    if (c.row.restock === "Yes") {
      const wh = c.row.warehouse_id ?? inv.warehouse_id ?? defaultWarehouse(c.companyId);
      for (const l of c.lines) {
        const item = l.item_id ? itemById(c.companyId, l.item_id) : undefined;
        if (!isStockItem(item) || num(l.qty) <= 0) continue;
        // Back into stock at the cost it left with, so COGS is undone exactly.
        const orig = get<Row>(`SELECT unit_cost FROM stock_moves WHERE company_id=? AND ref_type='sales_invoices' AND ref_id=? AND item_id=? ORDER BY id LIMIT 1`, c.companyId, inv.id, item!.id);
        const unitCost = orig ? num(orig.unit_cost) : num(item!.avg_cost);
        stockIn(c.companyId, { item: item!, warehouseId: wh, qty: num(l.qty), unitCost, date: c.row.date, refType: "credit_notes", refId: c.id });
        costBack += num(l.qty) * unitCost;
      }
    }
    costBack = round2(costBack);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Credit note ${c.row.number} on ${inv.number}`, source: `Credit note ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.salesReturns, debit: round2(num(c.row.subtotal) - num(c.row.discount)) },
        { code: ACC.tax, debit: round2(salesTaxTotal(c.row) - num(c.row.st_withheld)) },
        { code: ACC.fed, debit: num(c.row.fed_amount), memo: "FED" },
        { code: ACC.ar, credit: applied },
        { code: c.row.refund_from === "Cash" ? ACC.cash : ACC.bank, credit: refund, memo: refund > 0 ? "Refund to customer" : undefined },
        { code: ACC.inventory, debit: costBack },
        { code: ACC.cogs, credit: costBack },
      ],
    });
    // Only the part that reduced the balance counts against the invoice; the refund was paid out in cash.
    const credited = round2(num(inv.credited) + applied);
    run(`UPDATE sales_invoices SET credited=?, status=? WHERE id=?`, credited, settleStatus(grossOf(inv), inv.paid, credited), inv.id);
    run(`UPDATE credit_notes SET status='Posted', refunded=? WHERE id=?`, refund, c.id);
    return { message: refund > 0 ? `Credit note posted. ${plainAmt(refund)} is refunded to the customer.` : `Credit note posted. ${inv.number} reduced by ${plainAmt(total)}.` };
  },
  "credit_notes.cancel": (c) => {
    const inv = get<Row>(`SELECT * FROM sales_invoices WHERE id=? AND company_id=?`, c.row.invoice_id, c.companyId);
    if (!inv) throw new Error("Invoice not found.");
    const date = reversalDate(c.row.date);
    reverseDocJournals(c.companyId, `Credit note ${c.row.number}`, c.id, date);
    reverseStockMoves(c.companyId, "credit_notes", c.id, date);
    const credited = Math.max(round2(num(inv.credited) - (num(c.row.total) - num(c.row.st_withheld) - num(c.row.refunded))), 0);
    run(`UPDATE sales_invoices SET credited=?, status=? WHERE id=?`, credited, settleStatus(grossOf(inv), inv.paid, credited), inv.id);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: "Credit note cancelled. Stock and ledger entries were reversed." };
  },

  // ------------------------------------------------------ Sales debit notes
  "sales_invoices.debit": (c) => {
    // Pre-filled with the invoice's items and quantities; the user enters the extra amount per unit.
    const number = nextNumber(c.companyId, "sales_debit_notes", "SDN");
    const id = run(
      `INSERT INTO sales_debit_notes (company_id, number, invoice_id, party_id, date, reason, status, subtotal, discount, tax_amount, total, fbr_status)
       VALUES (?,?,?,?,?,?,'Draft',0,0,0,0,'Not submitted')`,
      c.companyId, number, c.id, c.row.party_id, today(), "Change in value of supply",
    ).id;
    for (const l of c.lines) {
      run(
        `INSERT INTO sales_debit_notes_lines (doc_id,item_id,description,qty,rate,tax_percent,fed_percent,extra_percent,further_percent,withheld_percent,amount) VALUES (?,?,?,?,0,?,?,?,?,?,0)`,
        id, l.item_id, l.description, l.qty, l.tax_percent ?? 0, num(l.fed_percent), num(l.extra_percent), num(l.further_percent), num(l.withheld_percent),
      );
    }
    return { message: "Draft debit note created. Enter the extra amount per unit on each line (remove lines that do not change), then post it.", redirect: `/e/sales_debit_notes/${id}` };
  },
  "sales_debit_notes.post": (c) => {
    requireLines(c);
    const inv = get<Row>(`SELECT * FROM sales_invoices WHERE id=? AND company_id=?`, c.row.invoice_id, c.companyId);
    if (!inv || !["Posted", "Partially Paid", "Paid"].includes(inv.status)) throw new Error("The invoice must be posted (and not cancelled or fully credited).");
    if (String(c.row.date) < String(inv.date)) throw new Error(`The date cannot be before the invoice date (${inv.date}).`);
    if (num(c.row.total) <= 0) throw new Error("Enter the extra amount on at least one line.");
    c.lines.forEach((l, i) => {
      if (num(l.qty) * num(l.rate) <= 0) throw new Error(`Line ${i + 1} has no extra amount. Enter a rate or remove the line.`);
    });
    if (c.row.reason === "Others" && !String(c.row.reason_remarks ?? "").trim()) throw new Error("Fill in the reason remarks (needed when the reason is Others).");
    const onInvoice = new Set(all<Row>(`SELECT item_id FROM sales_invoices_lines WHERE doc_id=? AND item_id IS NOT NULL`, inv.id).map((l) => l.item_id));
    for (const l of c.lines) {
      if (l.item_id && !onInvoice.has(l.item_id)) throw new Error(`"${itemById(c.companyId, l.item_id)?.name ?? "Item"}" is not on invoice ${inv.number}.`);
    }
    postJournal(c.companyId, {
      date: c.row.date, memo: `Debit note ${c.row.number} on ${inv.number}`, source: `Debit note ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.ar, debit: round2(num(c.row.total) - num(c.row.st_withheld)) },
        { code: ACC.sales, credit: round2(num(c.row.subtotal) - num(c.row.discount)) },
        { code: ACC.tax, credit: round2(salesTaxTotal(c.row) - num(c.row.st_withheld)) },
        { code: ACC.fed, credit: num(c.row.fed_amount), memo: "FED" },
      ],
    });
    // The invoice keeps the gross extra charge (debited) and the tax the customer withholds on it.
    const after = { ...inv, debited: round2(num(inv.debited) + num(c.row.total)), debit_withheld: round2(num(inv.debit_withheld) + num(c.row.st_withheld)) };
    run(`UPDATE sales_invoices SET debited=?, debit_withheld=?, status=? WHERE id=?`, after.debited, after.debit_withheld, settleStatus(grossOf(after), inv.paid, inv.credited), inv.id);
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: `Debit note posted. ${inv.number} now has ${plainAmt(num(c.row.total) - num(c.row.st_withheld))} more to collect.` };
  },
  "sales_debit_notes.cancel": (c) => {
    if (c.row.fbr_status === "Accepted") throw new Error("This debit note was accepted by FBR and cannot be cancelled. Issue a credit note on the invoice instead.");
    const inv = get<Row>(`SELECT * FROM sales_invoices WHERE id=? AND company_id=?`, c.row.invoice_id, c.companyId);
    if (!inv) throw new Error("Invoice not found.");
    const after = {
      ...inv,
      debited: Math.max(round2(num(inv.debited) - num(c.row.total)), 0),
      debit_withheld: Math.max(round2(num(inv.debit_withheld) - num(c.row.st_withheld)), 0),
    };
    if (num(inv.paid) + num(inv.credited) > grossOf(after) + 0.005) {
      throw new Error("The customer has already paid part of this extra charge. Reverse that payment first.");
    }
    reverseDocJournals(c.companyId, `Debit note ${c.row.number}`, c.id, reversalDate(c.row.date));
    run(`UPDATE sales_invoices SET debited=?, debit_withheld=?, status=? WHERE id=?`, after.debited, after.debit_withheld, settleStatus(grossOf(after), inv.paid, inv.credited), inv.id);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: "Debit note cancelled. Its ledger entries were reversed." };
  },

  // ----------------------------------------------------------- POS refunds
  "pos_sales.refund": (c) => {
    const id = createReturnDoc(c.companyId, POSR, { row: c.row, lines: c.lines });
    return { message: "Draft refund created. Set the quantities being returned, then post it.", redirect: `/e/pos_returns/${id}` };
  },
  "pos_returns.post": (c) => {
    const sale = checkReturn(c, POSR);
    const total = round2(num(c.row.total));
    let costBack = 0;
    if (c.row.restock === "Yes") {
      const wh = c.row.warehouse_id ?? sale.warehouse_id ?? defaultWarehouse(c.companyId);
      for (const l of c.lines) {
        const item = l.item_id ? itemById(c.companyId, l.item_id) : undefined;
        if (!isStockItem(item) || num(l.qty) <= 0) continue;
        // Back into stock at the cost it left with, so COGS is undone exactly.
        const orig = get<Row>(`SELECT unit_cost FROM stock_moves WHERE company_id=? AND ref_type='pos_sales' AND ref_id=? AND item_id=? ORDER BY id LIMIT 1`, c.companyId, sale.id, item!.id);
        const unitCost = orig ? num(orig.unit_cost) : num(item!.avg_cost);
        stockIn(c.companyId, { item: item!, warehouseId: wh, qty: num(l.qty), unitCost, date: c.row.date, refType: "pos_returns", refId: c.id });
        costBack += num(l.qty) * unitCost;
      }
    }
    costBack = round2(costBack);
    postJournal(c.companyId, {
      date: c.row.date, memo: `POS refund ${c.row.number} on ${sale.number}`, source: `POS refund ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.salesReturns, debit: round2(num(c.row.subtotal) - num(c.row.discount)) },
        { code: ACC.tax, debit: num(c.row.tax_amount) },
        { code: c.row.method === "Cash" ? ACC.cash : ACC.bank, credit: total, memo: "Refund to customer" },
        { code: ACC.inventory, debit: costBack },
        { code: ACC.cogs, credit: costBack },
      ],
    });
    const refunded = round2(num(sale.refunded) + total);
    run(`UPDATE pos_sales SET refunded=?, status=? WHERE id=?`, refunded, refunded >= num(sale.total) - 0.05 ? "Refunded" : "Partially Refunded", sale.id);
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: `Refund posted. Pay the customer ${plainAmt(total)} (${c.row.method === "Cash" ? "cash" : c.row.method.toLowerCase()}).` };
  },
  "pos_returns.cancel": (c) => {
    const sale = get<Row>(`SELECT * FROM pos_sales WHERE id=? AND company_id=?`, c.row.sale_id, c.companyId);
    if (!sale) throw new Error("POS sale not found.");
    const date = reversalDate(c.row.date);
    reverseStockMoves(c.companyId, "pos_returns", c.id, date);
    reverseDocJournals(c.companyId, `POS refund ${c.row.number}`, c.id, date);
    const refunded = Math.max(round2(num(sale.refunded) - num(c.row.total)), 0);
    run(`UPDATE pos_sales SET refunded=?, status=? WHERE id=?`, refunded, refunded <= 0.005 ? "Completed" : "Partially Refunded", sale.id);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: "Refund cancelled. Stock and ledger entries were reversed." };
  },

  // --------------------------------------------------------- Procurement
  "purchase_orders.submit": (c) => { requireLines(c); setStatus(c.table, c.companyId, c.id, "Pending Approval"); return { message: "Submitted for approval." }; },
  "purchase_orders.approve": simpleStatus("Approved", "Purchase order approved."),
  "purchase_orders.reject": simpleStatus("Rejected", "Purchase order rejected."),
  "purchase_orders.convert": (c) => {
    const bill = createLinked(c.companyId, "purchase_orders", "purchase_bills", c.id, { warehouse_id: defaultWarehouse(c.companyId) });
    setStatus(c.table, c.companyId, c.id, "Billed");
    return { message: "Draft purchase bill created.", redirect: `/e/purchase_bills/${bill}` };
  },
  "purchase_bills.post": (c) => {
    requireLines(c);
    const wh = c.row.warehouse_id ?? defaultWarehouse(c.companyId);
    const discountFactor = num(c.row.subtotal) > 0 ? 1 - num(c.row.discount) / num(c.row.subtotal) : 1;
    let stockValue = 0;
    let expenseValue = 0;
    for (const l of c.lines) {
      const item = l.item_id ? itemById(c.companyId, l.item_id) : undefined;
      const amount = round2(num(l.amount) * discountFactor);
      if (isStockItem(item) && num(l.qty) > 0) {
        stockIn(c.companyId, { item: item!, warehouseId: wh, qty: num(l.qty), unitCost: amount / num(l.qty), date: c.row.date, refType: "purchase_bills", refId: c.id });
        stockValue += amount;
      } else {
        expenseValue += amount;
      }
    }
    // Put rounding differences on expense so the journal always balances.
    const net = round2(num(c.row.subtotal) - num(c.row.discount));
    expenseValue = round2(net - stockValue);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Purchase bill ${c.row.number}`, source: `Bill ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.inventory, debit: round2(stockValue) },
        { code: ACC.generalExp, debit: expenseValue },
        { code: ACC.tax, debit: num(c.row.tax_amount) },
        { code: ACC.ap, credit: num(c.row.total) },
      ],
    });
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: `Bill ${c.row.number} posted.` };
  },
  "vendor_payments.post": (c) => {
    const bill = get<Row>(`SELECT * FROM purchase_bills WHERE id=? AND company_id=?`, c.row.bill_id, c.companyId);
    if (!bill || !["Posted", "Partially Paid"].includes(bill.status)) throw new Error("Bill is not open for payment.");
    const amount = round2(num(c.row.amount));
    const due = openBalance(bill);
    if (amount > due + 0.005) throw new Error(`Amount exceeds the outstanding balance of ${due}.`);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Payment ${c.row.number} for ${bill.number}`, source: `Payment ${c.row.number}`, sourceId: c.id,
      lines: [{ code: ACC.ap, debit: amount }, { code: c.row.method === "Cash" ? ACC.cash : ACC.bank, credit: amount }],
    });
    const paid = round2(num(bill.paid) + amount);
    run(`UPDATE purchase_bills SET paid=?, status=? WHERE id=?`, paid, settleStatus(grossOf(bill), paid, bill.credited), bill.id);
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: "Payment posted." };
  },
  "vendor_payments.reverse": (c) => {
    const bill = get<Row>(`SELECT * FROM purchase_bills WHERE id=? AND company_id=?`, c.row.bill_id, c.companyId);
    if (!bill) throw new Error("Bill not found.");
    reverseDocJournals(c.companyId, `Payment ${c.row.number}`, c.id, reversalDate(c.row.date));
    const paid = Math.max(round2(num(bill.paid) - num(c.row.amount)), 0);
    run(`UPDATE purchase_bills SET paid=?, status=? WHERE id=?`, paid, settleStatus(grossOf(bill), paid, bill.credited), bill.id);
    setStatus(c.table, c.companyId, c.id, "Reversed");
    return { message: `Payment reversed. ${bill.number} is open again for ${plainAmt(openBalance({ ...bill, paid }))}.` };
  },
  "purchase_bills.return": (c) => {
    const id = createReturnDoc(c.companyId, PRET, { row: c.row, lines: c.lines });
    return { message: "Draft purchase return created. Adjust the quantities, then post it.", redirect: `/e/purchase_returns/${id}` };
  },
  "purchase_bills.cancel": (c) => {
    if (num(c.row.paid) > 0 || num(c.row.credited) > 0) throw new Error("This bill has payments or purchase returns. Reverse those first, or create a purchase return instead.");
    const date = reversalDate(c.row.date);
    reverseStockMoves(c.companyId, "purchase_bills", c.id, date);
    reverseDocJournals(c.companyId, `Bill ${c.row.number}`, c.id, date);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: `Bill ${c.row.number} cancelled. Stock and ledger entries were reversed.` };
  },
  "purchase_returns.post": (c) => {
    const bill = checkReturn(c, PRET);
    const total = round2(num(c.row.total));
    const applied = Math.min(total, openBalance(bill));
    const refund = round2(total - applied);
    const t = computeTrade(c.lines as TradeLineInput[], c.row.discount);
    const wh = c.row.warehouse_id ?? bill.warehouse_id ?? defaultWarehouse(c.companyId);
    let stockValue = 0, costAdj = 0;
    c.lines.forEach((l, i) => {
      const item = l.item_id ? itemById(c.companyId, l.item_id) : undefined;
      const net = t.lines[i].net;
      if (!isStockItem(item)) return;
      if (c.row.restock === "Yes" && num(l.qty) > 0) {
        stockValue += stockOutAtCost(c.companyId, { item: item!, warehouseId: wh, qty: num(l.qty), unitCost: net / num(l.qty), date: c.row.date, refType: "purchase_returns", refId: c.id });
      } else {
        costAdj += net; // price reduction on goods already received / sold
      }
    });
    stockValue = round2(stockValue);
    costAdj = round2(costAdj);
    const expense = round2(num(c.row.subtotal) - num(c.row.discount) - stockValue - costAdj);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Purchase return ${c.row.number} on ${bill.number}`, source: `Purchase return ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.ap, debit: applied },
        { code: c.row.refund_from === "Cash" ? ACC.cash : ACC.bank, debit: refund, memo: refund > 0 ? "Refund from vendor" : undefined },
        { code: ACC.inventory, credit: stockValue },
        { code: ACC.cogs, credit: costAdj },
        { code: ACC.generalExp, debit: expense < 0 ? -expense : 0, credit: expense > 0 ? expense : 0 },
        { code: ACC.tax, credit: num(c.row.tax_amount) },
      ],
    });
    const credited = round2(num(bill.credited) + applied);
    run(`UPDATE purchase_bills SET credited=?, status=? WHERE id=?`, credited, settleStatus(grossOf(bill), bill.paid, credited), bill.id);
    run(`UPDATE purchase_returns SET status='Posted', refunded=? WHERE id=?`, refund, c.id);
    return { message: refund > 0 ? `Purchase return posted. The vendor owes us a refund of ${plainAmt(refund)}.` : `Purchase return posted. ${bill.number} reduced by ${plainAmt(total)}.` };
  },
  "purchase_returns.cancel": (c) => {
    const bill = get<Row>(`SELECT * FROM purchase_bills WHERE id=? AND company_id=?`, c.row.bill_id, c.companyId);
    if (!bill) throw new Error("Bill not found.");
    const date = reversalDate(c.row.date);
    reverseStockMoves(c.companyId, "purchase_returns", c.id, date);
    reverseDocJournals(c.companyId, `Purchase return ${c.row.number}`, c.id, date);
    const credited = Math.max(round2(num(bill.credited) - (num(c.row.total) - num(c.row.refunded))), 0);
    run(`UPDATE purchase_bills SET credited=?, status=? WHERE id=?`, credited, settleStatus(grossOf(bill), bill.paid, credited), bill.id);
    setStatus(c.table, c.companyId, c.id, "Cancelled");
    return { message: "Purchase return cancelled. Stock and ledger entries were reversed." };
  },

  // ----------------------------------------------------------- Inventory
  "stock_transfers.post": (c) => {
    requireLines(c);
    for (const l of c.lines) {
      const item = itemById(c.companyId, l.item_id);
      if (!isStockItem(item)) throw new Error(`"${item?.name ?? "Item"}" is not a stock item.`);
      stockOut(c.companyId, { item: item!, warehouseId: c.row.from_warehouse_id, qty: num(l.qty), date: c.row.date, refType: "stock_transfers", refId: c.id });
      run(
        `INSERT INTO stock_moves (company_id,item_id,warehouse_id,qty,unit_cost,date,ref_type,ref_id) VALUES (?,?,?,?,?,?,?,?)`,
        c.companyId, item!.id, c.row.to_warehouse_id, num(l.qty), num(item!.avg_cost), c.row.date, "stock_transfers", c.id,
      );
    }
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: "Transfer posted." };
  },
  "stock_adjustments.post": (c) => {
    requireLines(c);
    let value = 0;
    for (const l of c.lines) {
      const item = itemById(c.companyId, l.item_id);
      if (!isStockItem(item)) throw new Error(`"${item?.name ?? "Item"}" is not a stock item.`);
      const q = num(l.qty);
      if (q > 0) {
        stockIn(c.companyId, { item: item!, warehouseId: c.row.warehouse_id, qty: q, unitCost: num(item!.avg_cost), date: c.row.date, refType: "stock_adjustments", refId: c.id });
        value += q * num(item!.avg_cost);
      } else if (q < 0) {
        value -= stockOut(c.companyId, { item: item!, warehouseId: c.row.warehouse_id, qty: -q, date: c.row.date, refType: "stock_adjustments", refId: c.id });
      }
    }
    value = round2(value);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Stock adjustment ${c.row.number}`, source: `Adjustment ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.inventory, debit: value > 0 ? value : 0, credit: value < 0 ? -value : 0 },
        { code: ACC.generalExp, debit: value < 0 ? -value : 0, credit: value > 0 ? value : 0 },
      ],
    });
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: "Adjustment posted." };
  },

  // ------------------------------------------------------- Manufacturing
  "production_orders.start": simpleStatus("In Progress", "Production started."),
  "production_orders.complete": (c) => {
    const bom = getRow(c.companyId, entityOrThrow("boms"), c.row.bom_id);
    if (!bom || !bom.lines.length) throw new Error("The selected BOM has no components.");
    const outQty = Math.max(num(bom.row.output_qty), 0.0001);
    const factor = num(c.row.qty) / outQty;
    let material = 0;
    for (const l of bom.lines) {
      const item = itemById(c.companyId, l.item_id);
      if (!isStockItem(item)) continue;
      material += stockOut(c.companyId, { item: item!, warehouseId: c.row.warehouse_id, qty: round2(num(l.qty) * factor), date: c.row.date, refType: "production_orders", refId: c.id });
    }
    material = round2(material);
    const conversion = round2(num(c.row.labor_cost) + num(c.row.overhead_cost));
    const total = round2(material + conversion);
    const unit = num(c.row.qty) > 0 ? round2(total / num(c.row.qty)) : 0;
    const product = itemById(c.companyId, bom.row.item_id);
    if (!isStockItem(product)) throw new Error("The BOM's finished product must be a stock item.");
    stockIn(c.companyId, { item: product!, warehouseId: c.row.warehouse_id, qty: num(c.row.qty), unitCost: unit, date: c.row.date, refType: "production_orders", refId: c.id });
    postJournal(c.companyId, {
      date: c.row.date, memo: `Production ${c.row.number}`, source: `Production ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.inventory, debit: total },
        { code: ACC.inventory, credit: material },
        { code: ACC.prodcost, credit: conversion },
      ],
    });
    run(`UPDATE production_orders SET material_cost=?, total_cost=?, unit_cost=?, status='Completed' WHERE id=?`, material, total, unit, c.id);
    return { message: `Production complete. Unit cost ${unit}.` };
  },

  // ---------------------------------------------------------- Accounting
  "journal_entries.post": (c) => {
    if (c.lines.length < 2) throw new Error("A journal needs at least two lines.");
    const dr = round2(c.lines.reduce((s, l) => s + num(l.debit), 0));
    const cr = round2(c.lines.reduce((s, l) => s + num(l.credit), 0));
    if (dr <= 0 || Math.abs(dr - cr) > 0.01) throw new Error(`Debits (${dr}) must equal credits (${cr}).`);
    if (c.lines.some((l) => !l.account_id)) throw new Error("Every line needs an account.");
    run(`UPDATE journal_entries SET status='Posted', total_debit=?, source='Manual' WHERE id=?`, dr, c.id);
    return { message: "Journal posted." };
  },
  "bank_reconciliations.complete": (c) => {
    refreshBankRec(c.companyId, c.id);
    const rec = get<Row>(`SELECT * FROM bank_reconciliations WHERE id=? AND company_id=?`, c.id, c.companyId)!;
    if (Math.abs(num(rec.difference)) > 0.005) {
      throw new Error(`The cleared balance (${plainAmt(num(rec.cleared_balance))}) does not match the statement (${plainAmt(num(rec.statement_balance))}): difference ${plainAmt(num(rec.difference))}. Tick or untick items, or record missing bank charges/profit first.`);
    }
    setStatus(c.table, c.companyId, c.id, "Completed");
    return { message: `Reconciliation ${rec.number} completed. Cleared balance ${plainAmt(num(rec.cleared_balance))} agrees with the bank statement.` };
  },
  "bank_reconciliations.reopen": (c) => {
    const later = get<Row>(
      `SELECT number FROM bank_reconciliations WHERE company_id=? AND account_id=? AND id<>? AND (status='Draft' OR statement_date>?)`,
      c.companyId, c.row.account_id, c.id, c.row.statement_date,
    );
    if (later) throw new Error(`Reconciliation ${later.number} comes after this one. Only the latest reconciliation can be reopened.`);
    setStatus(c.table, c.companyId, c.id, "Draft");
    refreshBankRec(c.companyId, c.id);
    return { message: "Reopened. You can change the ticks and complete it again." };
  },
  "journal_entries.reverse": (c) => {
    if (c.row.source !== "Manual") throw new Error("Only manual entries can be reversed here. Cancel the source document instead.");
    if (c.row.reversed_by) throw new Error(`Already reversed by ${c.row.reversed_by}.`);
    const number = reverseJournal(c.companyId, c.row, reversalDate(c.row.date), c.id);
    return { message: `Reversed by ${number}.` };
  },

  // ------------------------------------------------------------------ HR
  "leave_requests.approve": (c) => {
    setStatus(c.table, c.companyId, c.id, "Approved");
    // Mark attendance as On Leave for each day in range.
    const from = new Date(c.row.from_date);
    const to = new Date(c.row.to_date);
    for (let dt = new Date(from); dt <= to; dt.setDate(dt.getDate() + 1)) {
      const day = dt.toISOString().slice(0, 10);
      const ex = get(`SELECT id FROM attendance WHERE company_id=? AND employee_id=? AND date=?`, c.companyId, c.row.employee_id, day);
      if (ex) run(`UPDATE attendance SET status='On Leave' WHERE id=?`, (ex as Row).id);
      else run(`INSERT INTO attendance (company_id,employee_id,date,status) VALUES (?,?,?,'On Leave')`, c.companyId, c.row.employee_id, day);
    }
    return { message: "Leave approved and attendance updated." };
  },
  "leave_requests.reject": simpleStatus("Rejected", "Leave rejected."),

  "payroll_runs.generate": (c) => {
    if (!/^\d{4}-\d{2}$/.test(String(c.row.period))) throw new Error("Period must look like 2026-11.");
    const dup = get(`SELECT id FROM payroll_runs WHERE company_id=? AND period=? AND id<>? AND status<>'Draft'`, c.companyId, c.row.period, c.id);
    if (dup) throw new Error("A payroll for this month has already been posted.");
    run(`DELETE FROM payroll_runs_lines WHERE doc_id=?`, c.id);
    const emps = all<Row>(`SELECT * FROM employees WHERE company_id=? AND status='Active' ORDER BY code`, c.companyId);
    if (!emps.length) throw new Error("No active employees found.");
    let gross = 0, ded = 0, net = 0;
    for (const emp of emps) {
      const absent = get<Row>(
        `SELECT COUNT(*) c FROM attendance WHERE company_id=? AND employee_id=? AND status='Absent' AND substr(date,1,7)=?`,
        c.companyId, emp.id, c.row.period,
      )!.c;
      const basic = num(emp.basic_salary);
      const allow = num(emp.allowances);
      const g = round2(basic + allow);
      const absentDed = round2((basic / 30) * absent);
      const taxDed = round2((g * num(emp.tax_percent)) / 100);
      const d = round2(absentDed + taxDed);
      const nt = round2(g - d);
      run(
        `INSERT INTO payroll_runs_lines (doc_id,employee_id,basic,allowances,absent_days,deductions,net) VALUES (?,?,?,?,?,?,?)`,
        c.id, emp.id, basic, allow, absent, d, nt,
      );
      gross += g; ded += d; net += nt;
    }
    run(`UPDATE payroll_runs SET gross=?, deductions=?, net=? WHERE id=?`, round2(gross), round2(ded), round2(net), c.id);
    return { message: `Payslips generated for ${emps.length} employees.` };
  },
  "payroll_runs.post": (c) => {
    if (!c.lines.length) throw new Error("Generate payslips first.");
    postJournal(c.companyId, {
      date: today(), memo: `Payroll ${c.row.period}`, source: `Payroll ${c.row.number}`, sourceId: c.id,
      lines: [
        { code: ACC.salariesExp, debit: num(c.row.gross) },
        { code: ACC.salaries, credit: num(c.row.net) },
        { code: ACC.deductions, credit: num(c.row.deductions) },
      ],
    });
    setStatus(c.table, c.companyId, c.id, "Posted");
    return { message: "Payroll posted." };
  },
  "payroll_runs.pay": (c) => {
    postJournal(c.companyId, {
      date: today(), memo: `Salary payment ${c.row.period}`, source: `Payroll ${c.row.number}`, sourceId: c.id,
      lines: [{ code: ACC.salaries, debit: num(c.row.net) }, { code: ACC.bank, credit: num(c.row.net) }],
    });
    setStatus(c.table, c.companyId, c.id, "Paid");
    return { message: "Marked as paid." };
  },

  // -------------------------------------------------------------- Assets
  "asset_disposals.post": (c) => {
    const a = get<Row>(`SELECT * FROM assets WHERE id=? AND company_id=?`, c.row.asset_id, c.companyId);
    if (!a || a.status !== "Active") throw new Error("Asset is not active.");
    const price = round2(num(c.row.sale_price));
    const book = round2(num(a.cost) - num(a.accumulated_depreciation));
    const gain = round2(price - book);
    postJournal(c.companyId, {
      date: c.row.date, memo: `Disposal of ${a.number}`, source: `Disposal ${a.number}`, sourceId: c.id,
      lines: [
        { code: c.row.method === "Cash" ? ACC.cash : ACC.bank, debit: price },
        { code: ACC.accdep, debit: num(a.accumulated_depreciation) },
        { code: ACC.loss, debit: gain < 0 ? -gain : 0 },
        { code: ACC.fixed, credit: num(a.cost) },
        { code: ACC.gain, credit: gain > 0 ? gain : 0 },
      ],
    });
    run(`UPDATE assets SET status='Disposed', book_value=0 WHERE id=?`, a.id);
    run(`UPDATE asset_disposals SET status='Posted', gain_loss=? WHERE id=?`, gain, c.id);
    return { message: `Asset disposed. ${gain >= 0 ? "Gain" : "Loss"}: ${Math.abs(gain)}.` };
  },
  "asset_revaluations.post": (c) => {
    const a = get<Row>(`SELECT * FROM assets WHERE id=? AND company_id=?`, c.row.asset_id, c.companyId);
    if (!a || a.status !== "Active") throw new Error("Asset is not active.");
    const diff = round2(num(c.row.new_value) - num(a.book_value));
    postJournal(c.companyId, {
      date: c.row.date, memo: `Revaluation of ${a.number}`, source: `Revaluation ${a.number}`, sourceId: c.id,
      lines: [
        { code: ACC.fixed, debit: diff > 0 ? diff : 0, credit: diff < 0 ? -diff : 0 },
        { code: ACC.reval, debit: diff < 0 ? -diff : 0, credit: diff > 0 ? diff : 0 },
      ],
    });
    run(`UPDATE assets SET cost=cost+?, book_value=? WHERE id=?`, diff, round2(num(c.row.new_value)), a.id);
    run(`UPDATE asset_revaluations SET status='Posted', difference=? WHERE id=?`, diff, c.id);
    return { message: "Revaluation posted." };
  },
};

/** Books the purchase of a newly registered asset: Dr Fixed Assets, Cr funding account. */
export function postAssetAcquisition(companyId: number, assetId: number) {
  const a = get<Row>(`SELECT * FROM assets WHERE id=? AND company_id=?`, assetId, companyId);
  if (!a) throw new Error("Asset not found.");
  const credit = ({ Bank: ACC.bank, Cash: ACC.cash, Payable: ACC.ap } as Record<string, string>)[a.funding] ?? "3000";
  postJournal(companyId, {
    date: a.purchase_date, memo: `Purchase of asset ${a.number}`, source: `Asset ${a.number}`, sourceId: a.id,
    lines: [{ code: ACC.fixed, debit: num(a.cost) }, { code: credit, credit: num(a.cost) }],
  });
}

// ------------------------------------------------------ list-level actions
export function runListAction(companyId: number, entityKey: string, action: string): ActionResult {
  if (entityKey === "assets" && action === "depreciate_all") {
    return tx(() => {
      const period = today().slice(0, 7);
      let count = 0, total = 0;
      for (const a of all<Row>(`SELECT * FROM assets WHERE company_id=? AND status='Active'`, companyId)) {
        if (get(`SELECT 1 x FROM asset_depreciations WHERE company_id=? AND asset_id=? AND period=?`, companyId, a.id, period)) continue;
        const monthly = (num(a.cost) - num(a.salvage_value)) / (num(a.life_years) * 12);
        const remaining = num(a.cost) - num(a.salvage_value) - num(a.accumulated_depreciation);
        const amount = round2(Math.min(monthly, Math.max(remaining, 0)));
        if (amount <= 0) continue;
        run(`INSERT INTO asset_depreciations (company_id, asset_id, period, amount) VALUES (?,?,?,?)`, companyId, a.id, period, amount);
        const acc = round2(num(a.accumulated_depreciation) + amount);
        run(`UPDATE assets SET accumulated_depreciation=?, book_value=? WHERE id=?`, acc, round2(num(a.cost) - acc), a.id);
        postJournal(companyId, {
          date: today(), memo: `Depreciation ${period} ${a.number}`, source: `Depreciation ${a.number}`, sourceId: a.id,
          lines: [{ code: ACC.depExp, debit: amount }, { code: ACC.accdep, credit: amount }],
        });
        count++; total += amount;
      }
      return { message: count ? `Depreciation posted for ${count} asset(s): ${round2(total)}.` : `Nothing to depreciate for ${period}.` };
    });
  }
  throw new Error("Unknown action.");
}

// -------------------------------------------------------------------- POS
export interface PosLine { itemId: number; qty: number; price: number }

export function posCheckout(companyId: number, input: { warehouseId: number; method: string; customer?: string; discount: number; taxPercent: number; lines: PosLine[] }) {
  return tx(() => {
    if (!input.lines.length) throw new Error("Cart is empty.");
    if (!get(`SELECT 1 x FROM warehouses WHERE id=? AND company_id=?`, input.warehouseId, companyId)) throw new Error("Select an outlet.");
    if (!["Cash", "Card", "Bank"].includes(input.method)) throw new Error("Invalid payment method.");
    const date = today();
    const number = nextNumber(companyId, "pos_sales", "POS");
    const prepared = input.lines.map((l) => {
      const item = itemById(companyId, l.itemId);
      if (!item) throw new Error("Item not found.");
      const qty = num(l.qty);
      if (qty <= 0) throw new Error("Quantity must be positive.");
      // Price comes from the cart but never below zero; the item master price is the default.
      return { item, qty, price: Math.max(num(l.price), 0) };
    });
    const subtotal = round2(prepared.reduce((s, l) => s + l.qty * l.price, 0));
    const discount = Math.min(Math.max(num(input.discount), 0), subtotal);
    const tax = round2(((subtotal - discount) * Math.max(num(input.taxPercent), 0)) / 100);
    const total = round2(subtotal - discount + tax);
    const id = run(
      `INSERT INTO pos_sales (company_id,number,date,warehouse_id,customer_name,method,subtotal,discount,tax_amount,total,status)
       VALUES (?,?,?,?,?,?,?,?,?,?,'Completed')`,
      companyId, number, date, input.warehouseId, input.customer || "Walk-in", input.method, subtotal, discount, tax, total,
    ).id;
    let cogs = 0;
    for (const l of prepared) {
      run(`INSERT INTO pos_sales_lines (doc_id,item_id,description,qty,rate,amount) VALUES (?,?,?,?,?,?)`,
        id, l.item.id, l.item.name, l.qty, l.price, round2(l.qty * l.price));
      if (isStockItem(l.item)) {
        cogs += stockOut(companyId, { item: l.item, warehouseId: input.warehouseId, qty: l.qty, date, refType: "pos_sales", refId: id });
      }
    }
    postJournal(companyId, {
      date, memo: `POS sale ${number}`, source: `POS ${number}`, sourceId: id,
      lines: [
        { code: input.method === "Cash" ? ACC.cash : ACC.bank, debit: total },
        { code: ACC.sales, credit: round2(subtotal - discount) },
        { code: ACC.tax, credit: tax },
        { code: ACC.cogs, debit: cogs },
        { code: ACC.inventory, credit: cogs },
      ],
    });
    return { id, number, total };
  });
}
