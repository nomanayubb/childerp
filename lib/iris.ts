// IRIS bulk-import rows for the monthly sales tax return.
// Column order follows FBR's own templates (downloaded from e.fbr.gov.pk/SOP/IRIS/help):
//   Sales_Invoice_Template.xlsm    v1.0.44  "DOMESTIC SALES INVOICES (DSI)"     columns A..AD
//   Purchase_Invoice_Template.xlsm v1.0.29  "DOMESTIC PURCHASES INVOICES (DPI)" columns A..AB
// The user pastes the rows into the template from row 7, runs the template's own Validate
// button (it stamps the control code IRIS checks), then imports it under Invoice Management.
import { all, get } from "./db";
import { computeTrade, type TradeLineInput } from "./trade";

// Database rows (same convention as the rest of lib/): columns are read by name.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const digits = (v: unknown) => String(v ?? "").replace(/[^0-9]/g, "");
const money = (v: number) => (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-11-30 -> 30-Nov-2026 (Excel reads this as a date in any locale). */
const xlDate = (iso: string) => { const [y, m, d] = String(iso).split("-"); return `${d}-${MONTHS[Number(m) - 1]}-${y}`; };

export const SALES_COLUMNS = [
  "Sr.", "Buyer Registration No", "Buyer Name", "Buyer Type", "Sale Origination Province of Supplier", "Destination of Supply",
  "Document Type", "Document Number", "Document Date", "HS Code Description", "Sale Type", "Rate", "", "Quantity", "UoM",
  "Value of Sales Excluding Sales Tax", "Sales Tax/ FED in ST Mode", "Fixed / Notified value or Retail Price", "Extra Tax", "Further Tax",
  "Total Value of Sales (In case of PFAD only)", "ST Withheld at Source", "SRO No./ Schedule No.", "Item S. No.", "Invoice Reference No.",
  "Reasons", "Reason Remarks", "Product Description", "Petroleum Levy Rate", "Additional Sales Tax Rate",
];
export const PURCHASE_COLUMNS = [
  "Sr.", "Seller Registration No", "Seller Name", "Seller Type", "Sale Origination Province of Supplier", "Destination of Supply",
  "Document Type", "Document Number", "Document Date", "HS Code Description", "Purchase Type", "Rate", "", "Quantity", "UoM",
  "Value of Purchases", "Sales Tax/ FED in ST Mode", "Fixed Retail Value", "Extra Tax", "", "FED Charged", "ST Withheld as WH Agent",
  "SRO No./ Schedule No.", "Item S. No.", "Invoice Ref No.", "Reasons", "Reason Remarks", "Product Description",
];

// Our credit-note / purchase-return reasons mapped onto FBR's reason list.
const NOTE_REASON: Record<string, string> = {
  "Goods returned": "Return of goods", "Damaged goods": "Return of goods",
  "Price reduction / discount": "Change in value of supply", "Billing mistake": "Change in value of supply", "Other": "Others",
};
const reasonOf = (r: unknown) => NOTE_REASON[String(r)] ?? String(r ?? "");

export interface IrisExport { columns: string[]; rows: (string | number)[][]; problems: string[] }

function itemMap(companyId: number) {
  return new Map(all<Row>(`SELECT * FROM items WHERE company_id=?`, companyId).map((i) => [i.id, i]));
}

const rateText = (line: Row, item: Row | undefined) => (item?.fbr_rate_desc?.trim() ? item.fbr_rate_desc.trim() : `${n(line.tax_percent)}%`);

/** Problems IRIS's own validation would raise for one line. */
function lineProblems(label: string, i: number, line: Row, item: Row | undefined): string[] {
  const out: string[] = [];
  const where = `${label} line ${i + 1}${item ? ` (${item.name})` : ""}`;
  if (!item) return [`${where}: no item selected.`];
  if (!/^\d{4}\.\d{4}$/.test(String(item.hs_code ?? "").trim())) out.push(`${where}: item needs an HS code like 0101.2100.`);
  if (!String(item.fbr_uom ?? "").trim()) out.push(`${where}: item has no FBR unit of measure.`);
  if (/^goods at standard rate/i.test(String(item.fbr_sale_type ?? "")) && n(line.tax_percent) === 0 && !item.fbr_rate_desc) {
    out.push(`${where}: sale type is "standard rate" but the tax is 0%. Use "Exempt goods" or "Goods at zero-rate" on the item, or charge the tax.`);
  }
  return out;
}

/** Domestic sales invoices (Annex-C): invoices, debit notes and credit notes, one row per line. */
export function irisSales(companyId: number, from: string, to: string): IrisExport {
  const co = get<Row>(`SELECT province FROM companies WHERE id=?`, companyId);
  const items = itemMap(companyId);
  const problems: string[] = [];
  const rows: (string | number)[][] = [];
  if (!co?.province) problems.push("Set your company province (Settings → FBR digital invoicing).");

  const docs: { kind: string; table: string; row: Row; ref: string; reason: string; remarks: string }[] = [];
  for (const r of all<Row>(`SELECT * FROM sales_invoices WHERE company_id=? AND status IN ('Posted','Partially Paid','Paid','Credited') AND date BETWEEN ? AND ? ORDER BY date, id`, companyId, from, to)) {
    docs.push({ kind: "Sale Invoice", table: "sales_invoices", row: r, ref: "", reason: "", remarks: "" });
  }
  const origRef = (invoiceId: number) => {
    const o = get<Row>(`SELECT number, fbr_invoice_no FROM sales_invoices WHERE id=? AND company_id=?`, invoiceId, companyId);
    return String(o?.fbr_invoice_no || o?.number || "");
  };
  for (const r of all<Row>(`SELECT * FROM sales_debit_notes WHERE company_id=? AND status='Posted' AND date BETWEEN ? AND ? ORDER BY date, id`, companyId, from, to)) {
    docs.push({ kind: "Debit Note", table: "sales_debit_notes", row: r, ref: origRef(r.invoice_id), reason: String(r.reason ?? ""), remarks: String(r.reason_remarks ?? "") });
  }
  for (const r of all<Row>(`SELECT * FROM credit_notes WHERE company_id=? AND status='Posted' AND date BETWEEN ? AND ? ORDER BY date, id`, companyId, from, to)) {
    docs.push({ kind: "Credit Note", table: "credit_notes", row: r, ref: origRef(r.invoice_id), reason: reasonOf(r.reason), remarks: reasonOf(r.reason) === "Others" ? String(r.notes ?? "") : "" });
  }

  for (const d of docs) {
    const buyer = d.row.party_id ? get<Row>(`SELECT * FROM customers WHERE id=? AND company_id=?`, d.row.party_id, companyId) : null;
    const lines = all<Row>(`SELECT * FROM "${d.table}_lines" WHERE doc_id=? ORDER BY id`, d.row.id);
    const t = computeTrade(lines as TradeLineInput[], d.row.discount);
    const reg = buyer?.registration_type === "Unregistered" ? "Unregistered" : "Registered";
    const label = `${d.kind} ${d.row.number}`;
    if (!buyer) problems.push(`${label}: no customer.`);
    else {
      if (reg === "Registered" && ![7, 9, 13].includes(digits(buyer.ntn).length)) problems.push(`${label}: customer "${buyer.name}" is Registered but has no valid NTN/CNIC.`);
      if (!buyer.province) problems.push(`${label}: customer "${buyer.name}" has no province.`);
    }
    if (d.kind === "Debit Note" && d.reason === "Others" && !d.remarks.trim()) problems.push(`${label}: reason is Others but there are no remarks.`);
    lines.forEach((l, i) => {
      const item = items.get(l.item_id);
      const c = t.lines[i];
      problems.push(...lineProblems(label, i, l, item));
      rows.push([
        rows.length + 1, digits(buyer?.ntn), buyer?.name ?? "", reg, co?.province ?? "", buyer?.province ?? "",
        d.kind, d.row.number, xlDate(d.row.date), item?.hs_code ? `${String(item.hs_code).trim()}:-` : "", item?.fbr_sale_type ?? "",
        rateText(l, item), "", n(l.qty), item?.fbr_uom ?? "",
        money(c.net), money(c.tax), "", money(c.extra), money(c.further), "", money(c.withheld),
        item?.sro_schedule_no ?? "", item?.sro_item_serial_no ?? "", d.ref, d.reason, d.remarks,
        String(l.description || item?.name || "").slice(0, 250), "", "",
      ]);
    });
  }
  return { columns: SALES_COLUMNS, rows, problems };
}

/** Domestic purchase invoices (Annex-A): bills and purchase returns (as supplier credit notes), one row per line. */
export function irisPurchases(companyId: number, from: string, to: string): IrisExport {
  const co = get<Row>(`SELECT province FROM companies WHERE id=?`, companyId);
  const items = itemMap(companyId);
  const problems: string[] = [];
  const rows: (string | number)[][] = [];
  if (!co?.province) problems.push("Set your company province (Settings → FBR digital invoicing).");

  const docs: { kind: string; table: string; row: Row; number: string; ref: string; reason: string }[] = [];
  for (const r of all<Row>(`SELECT * FROM purchase_bills WHERE company_id=? AND status IN ('Posted','Partially Paid','Paid','Credited') AND date BETWEEN ? AND ? ORDER BY date, id`, companyId, from, to)) {
    docs.push({ kind: "Purchase Invoice", table: "purchase_bills", row: r, number: String(r.vendor_ref || r.number), ref: "", reason: "" });
    if (!r.vendor_ref) problems.push(`Bill ${r.number}: no vendor invoice number; our bill number is used instead.`);
  }
  for (const r of all<Row>(`SELECT * FROM purchase_returns WHERE company_id=? AND status='Posted' AND date BETWEEN ? AND ? ORDER BY date, id`, companyId, from, to)) {
    const bill = get<Row>(`SELECT number, vendor_ref FROM purchase_bills WHERE id=? AND company_id=?`, r.bill_id, companyId);
    docs.push({ kind: "Credit Note", table: "purchase_returns", row: r, number: String(r.number), ref: String(bill?.vendor_ref || bill?.number || ""), reason: reasonOf(r.reason) });
  }

  for (const d of docs) {
    const vendor = d.row.party_id ? get<Row>(`SELECT * FROM vendors WHERE id=? AND company_id=?`, d.row.party_id, companyId) : null;
    const lines = all<Row>(`SELECT * FROM "${d.table}_lines" WHERE doc_id=? ORDER BY id`, d.row.id);
    const t = computeTrade(lines as TradeLineInput[], d.row.discount);
    const reg = vendor?.registration_type === "Unregistered" ? "Unregistered" : vendor?.registration_type === "Registered" ? "Registered" : digits(vendor?.ntn) ? "Registered" : "Unregistered";
    const label = `${d.kind} ${d.row.number}`;
    if (!vendor) problems.push(`${label}: no vendor.`);
    else {
      if (reg === "Registered" && ![7, 9, 13].includes(digits(vendor.ntn).length)) problems.push(`${label}: vendor "${vendor.name}" is Registered but has no valid NTN/CNIC.`);
      if (!vendor.province) problems.push(`${label}: vendor "${vendor.name}" has no province.`);
    }
    lines.forEach((l, i) => {
      const item = items.get(l.item_id);
      const c = t.lines[i];
      problems.push(...lineProblems(label, i, l, item));
      rows.push([
        rows.length + 1, digits(vendor?.ntn), vendor?.name ?? "", reg, vendor?.province ?? "", co?.province ?? "",
        d.kind, d.number, xlDate(d.row.date), item?.hs_code ? `${String(item.hs_code).trim()}:-` : "", item?.fbr_sale_type ?? "",
        rateText(l, item), "", n(l.qty), item?.fbr_uom ?? "",
        money(c.net), money(c.tax), "", "", "", "", "",
        item?.sro_schedule_no ?? "", item?.sro_item_serial_no ?? "", d.ref, d.reason, "",
        String(l.description || item?.name || "").slice(0, 250),
      ]);
    });
  }
  return { columns: PURCHASE_COLUMNS, rows, problems };
}

/** CSV with a UTF-8 BOM so Excel opens Urdu/special characters correctly. */
export function toCsv(x: IrisExport): string {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [x.columns, ...x.rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
