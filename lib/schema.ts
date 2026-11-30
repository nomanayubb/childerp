// Central definition of every ERP entity. The UI, database tables and
// CRUD logic are all generated from this file.

export type FieldType =
  | "text" | "number" | "money" | "date" | "select"
  | "ref" | "textarea" | "bool" | "email" | "phone";

export interface Field {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  ref?: string;          // entity key for type "ref"
  refWhere?: string;     // extra SQL filter for ref dropdown
  default?: string | number;
  list?: boolean;        // show as column in list view
  readonly?: boolean;    // computed / system managed
  hidden?: boolean;      // stored but not shown in form
  help?: string;
}

export interface Action {
  key: string;
  label: string;
  from?: string[];       // statuses the button is available in
  style?: "primary" | "danger";
  confirm?: string;
  level?: "edit";                  // default needs "full" access; "edit" = only creates/moves drafts
  hideIf?: string[];               // hide when any of these row fields is set (non-zero)
  onlyIf?: Record<string, string>; // show only when row[field] equals the value
}

/** Whether an action button applies to this record (status + field conditions). */
export function actionApplies(a: Action, row: Record<string, unknown>): boolean {
  if (a.from && !a.from.includes(String(row.status ?? ""))) return false;
  if (a.hideIf?.some((f) => row[f] != null && row[f] !== "" && Number(row[f]) !== 0)) return false;
  if (a.onlyIf && Object.entries(a.onlyIf).some(([f, v]) => String(row[f] ?? "") !== v)) return false;
  return true;
}

export interface Entity {
  key: string;
  table?: string;
  module: string;
  also?: string[];
  label: string;
  plural: string;
  fields: Field[];
  lines?: Field[];
  linesLabel?: string;
  linesReadonly?: boolean;
  labelSql?: string;
  numbered?: string;
  trade?: boolean;
  lock?: string[];
  actions?: Action[];
  listActions?: Action[];
  where?: string;
  defaults?: Record<string, string | number>;
  searchFields?: string[];
  noCreate?: boolean;
  print?: boolean;
  panel?: string;
  sort?: string;
}

// ---- field helpers -------------------------------------------------------
type O = Partial<Field>;
const t = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "text", ...o });
const ta = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "textarea", ...o });
const n = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "number", ...o });
const m = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "money", ...o });
const d = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "date", ...o });
const s = (name: string, label: string, options: string[], o: O = {}): Field => ({ name, label, type: "select", options, default: options[0], ...o });
const r = (name: string, label: string, ref: string, o: O = {}): Field => ({ name, label, type: "ref", ref, ...o });
const b = (name: string, label: string, o: O = {}): Field => ({ name, label, type: "bool", ...o });
const status = (options: string[]): Field => s("status", "Status", options, { readonly: true, list: true });

const tradeTotals = (): Field[] => [
  m("subtotal", "Subtotal", { readonly: true }),
  m("discount", "Discount", { default: 0 }),
  m("tax_amount", "Tax", { readonly: true }),
  m("total", "Total", { readonly: true, list: true }),
];

// Sales documents also carry further tax, FED and extra tax (see lib/trade.ts).
const salesTotals = (returnDoc = false): Field[] => [
  m("subtotal", "Subtotal", { readonly: true }),
  returnDoc
    ? m("discount", "Share of original discount", { readonly: true, default: 0, help: "Worked out automatically from the original document's discount." })
    : m("discount", "Discount", { default: 0 }),
  m("tax_amount", "Sales tax", { readonly: true }),
  m("further_tax", "Further tax", { readonly: true, default: 0, help: "Added automatically on taxable lines when the customer is unregistered (rate in Settings)." }),
  m("fed_amount", "FED", { readonly: true, default: 0 }),
  m("extra_tax", "Extra tax", { readonly: true, default: 0 }),
  m("total", "Total", { readonly: true, list: true }),
  m("st_withheld", "Sales tax withheld by customer", { readonly: true, default: 0, help: "The customer pays this part of the sales tax to FBR directly, so they pay you the total minus this." }),
];

const salesLines = (): Field[] => [
  r("item_id", "Item", "items"),
  t("description", "Description"),
  n("qty", "Qty", { default: 1 }),
  m("rate", "Rate", { default: 0 }),
  n("tax_percent", "Tax %", { default: 0 }),
  n("fed_percent", "FED %", { default: 0 }),
  n("extra_percent", "Extra tax %", { default: 0 }),
  n("further_percent", "Further tax %", { readonly: true, default: 0 }),
  n("withheld_percent", "ST withheld %", { readonly: true, default: 0 }),
  m("amount", "Amount", { readonly: true }),
];

// Returns/refunds: the discount is the original document's discount, shared pro rata (set by the server).
const returnTotals = (): Field[] => [
  m("subtotal", "Subtotal", { readonly: true }),
  m("discount", "Share of original discount", { readonly: true, default: 0, help: "Worked out automatically from the original document's discount." }),
  m("tax_amount", "Tax", { readonly: true }),
  m("total", "Total", { readonly: true, list: true }),
];

const tradeLines = (): Field[] => [
  r("item_id", "Item", "items"),
  t("description", "Description"),
  n("qty", "Qty", { default: 1 }),
  m("rate", "Rate", { default: 0 }),
  n("tax_percent", "Tax %", { default: 0 }),
  m("amount", "Amount", { readonly: true }),
];

// FBR reference values (Technical Specification for DI API v1.12).
// Spellings follow FBR's own reference lists (IRIS sales invoice template v1.0.44 and the DI spec sample).
export const FBR_PROVINCES = ["", "PUNJAB", "SINDH", "KHYBER PAKHTUNKHWA", "BALOCHISTAN", "CAPITAL TERRITORY", "AZAD JAMMU AND KASHMIR", "GILGIT BALTISTAN", "FATA/PATA"];
export const FBR_SALE_TYPES = ["Goods at standard rate (default)", "Goods at Reduced Rate", "Exempt goods", "Goods at zero-rate"];
/** FBR's reasons for debit and credit notes (IRIS reference list). */
export const FBR_NOTE_REASONS = ["Change in value of supply", "Change in amount of tax", "Return of goods", "Cancellation of supply", "Change in nature of supply", "Others"];
export const FBR_SCENARIOS = ["SN001", "SN002", "SN005", "SN006", "SN007", "SN026", "SN027", "SN028"];

export const MODULES: { key: string; label: string; icon: string; desc: string }[] = [
  { key: "sales", label: "Sales", icon: "🧾", desc: "Quotations, orders, invoicing and payment recovery" },
  { key: "procurement", label: "Procurement", icon: "🛒", desc: "Vendors, purchase orders, bills and approvals" },
  { key: "inventory", label: "Inventory & Warehouse", icon: "📦", desc: "Multi-warehouse stock, barcodes and transfers" },
  { key: "manufacturing", label: "Assembling & Production", icon: "🏭", desc: "Bills of materials, production orders and job costing" },
  { key: "accounting", label: "Financial Management", icon: "📒", desc: "General ledger, budgets and cash flow" },
  { key: "hr", label: "HRM & Payroll", icon: "👥", desc: "Employees, attendance, leave, shifts and payroll" },
  { key: "crm", label: "CRM", icon: "🤝", desc: "Leads, customers, activities and campaigns" },
  { key: "projects", label: "Project Management", icon: "📐", desc: "Planning, BOQ, time tracking and project budgets" },
  { key: "assets", label: "Asset Management", icon: "🏗️", desc: "Registration, depreciation, disposal, revaluation" },
  { key: "pos", label: "POS", icon: "🏪", desc: "Multi-outlet retail billing and outlet stock" },
  { key: "reports", label: "Reports", icon: "📊", desc: "P&L, balance sheet, inventory, sales and purchase reports" },
];

export const ENTITIES: Entity[] = [
  // ------------------------------------------------------------- CRM / parties
  {
    key: "customers", module: "crm", also: ["sales"], label: "Customer", plural: "Customers",
    fields: [
      t("name", "Name", { required: true, list: true }),
      phone("phone", "Phone", { list: true }),
      { name: "email", label: "Email", type: "email" },
      t("ntn", "NTN / CNIC", { list: true, help: "7-digit NTN or 13-digit CNIC (dashes are ignored). Needed on FBR invoices for registered buyers." }),
      s("registration_type", "Sales tax registration", ["Registered", "Unregistered"], { help: "Sent to FBR as the buyer registration type." }),
      s("province", "Province", FBR_PROVINCES, { help: "Required on FBR invoices." }),
      t("city", "City", { list: true }),
      ta("address", "Address"),
      m("credit_limit", "Credit limit", { default: 0 }),
      n("st_withholding_percent", "Sales tax withheld by this customer (% of sales tax)", {
        default: 0,
        help: "For withholding agents (e.g. government departments) that keep back part of the sales tax and pay it to FBR themselves: 20 for one-fifth, 100 for all of it. 0 = none.",
      }),
    ],
    labelSql: "name", searchFields: ["name", "phone", "ntn"], panel: "customer",
  },
  {
    key: "leads", module: "crm", label: "Lead", plural: "Leads",
    fields: [
      t("name", "Contact name", { required: true, list: true }),
      t("company", "Company", { list: true }),
      phone("phone", "Phone"),
      { name: "email", label: "Email", type: "email" },
      s("source", "Source", ["WhatsApp", "Website", "Referral", "Facebook", "Exhibition", "Cold call", "Other"], { list: true }),
      s("status", "Status", ["New", "Contacted", "Qualified", "Won", "Lost"], { list: true }),
      m("expected_value", "Expected value", { default: 0, list: true }),
      t("owner", "Assigned to"),
      ta("notes", "Notes"),
    ],
    labelSql: "name", searchFields: ["name", "company", "phone"],
    actions: [{ key: "convert", label: "Convert to customer", from: ["New", "Contacted", "Qualified"], style: "primary", level: "edit" }],
  },
  {
    key: "activities", module: "crm", label: "Sales activity", plural: "Sales Activities",
    fields: [
      s("type", "Type", ["Call", "Meeting", "Email", "Visit", "Task"], { list: true }),
      t("subject", "Subject", { required: true, list: true }),
      r("lead_id", "Lead", "leads"),
      r("customer_id", "Customer", "customers", { list: true }),
      d("date", "Date", { required: true, list: true }),
      b("done", "Completed", { list: true }),
      ta("notes", "Notes"),
    ],
    labelSql: "subject", sort: "date DESC",
  },
  {
    key: "campaigns", module: "crm", label: "Campaign", plural: "CRM Campaigns",
    fields: [
      t("name", "Campaign name", { required: true, list: true }),
      s("channel", "Channel", ["WhatsApp", "Email", "SMS", "Social media", "Events", "Print"], { list: true }),
      d("start_date", "Start", { list: true }),
      d("end_date", "End"),
      m("budget", "Budget", { default: 0, list: true }),
      m("spent", "Spent", { default: 0 }),
      n("leads_generated", "Leads generated", { default: 0, list: true }),
      s("status", "Status", ["Planned", "Active", "Completed"], { list: true }),
      ta("notes", "Notes"),
    ],
    labelSql: "name",
  },

  // -------------------------------------------------------------- Inventory
  {
    key: "items", module: "inventory", also: ["sales", "procurement", "manufacturing"], label: "Item", plural: "Items",
    fields: [
      t("code", "Code / SKU", { required: true, list: true }),
      t("name", "Name", { required: true, list: true }),
      t("barcode", "Barcode", { help: "Scan or type; used by the POS terminal" }),
      t("category", "Category", { list: true }),
      s("unit", "Unit", ["Pcs", "Kg", "Meter", "Box", "Ltr", "Ton", "Set"]),
      s("type", "Type", ["Stock item", "Raw material", "Finished good", "Service"], { list: true }),
      m("sale_price", "Sale price", { default: 0, list: true }),
      m("avg_cost", "Average cost", { default: 0, readonly: true, list: true }),
      n("reorder_level", "Reorder level", { default: 0 }),
      n("tax_percent", "Sales tax %", { default: 18, help: "Default rate filled in when this item is added to a document." }),
      n("fed_percent", "FED %", { default: 0, help: "Federal Excise Duty on this item, if any (filled in on sales lines)." }),
      n("extra_tax_percent", "Extra tax %", { default: 0, help: "Extra tax under the Sales Tax Act for specified goods, if any." }),
      b("no_further_tax", "Exempt from further tax", { help: "Tick if further tax does not apply to this item even for unregistered buyers." }),
      t("hs_code", "HS code (FBR)", { help: "Format 0000.0000, e.g. 0101.2100. Required for FBR invoices." }),
      t("fbr_uom", "FBR unit of measure", { default: "Numbers, pieces, units", help: "Must match FBR's list for the HS code exactly (e.g. KG, Square Metre)." }),
      s("fbr_sale_type", "FBR sale type", FBR_SALE_TYPES),
      t("fbr_rate_desc", "FBR rate text (optional)", { help: "Overrides the rate text sent to FBR, e.g. an exact FBR rate description. Leave blank to send the tax % (e.g. 18%)." }),
      t("sro_schedule_no", "SRO schedule no. (optional)"),
      t("sro_item_serial_no", "SRO item serial no. (optional)"),
    ],
    labelSql: "code || ' - ' || name", searchFields: ["code", "name", "barcode", "category"], panel: "item",
  },
  {
    key: "warehouses", module: "inventory", label: "Warehouse", plural: "Warehouses",
    fields: [
      t("name", "Name", { required: true, list: true }),
      s("type", "Type", ["Warehouse", "Outlet"], { list: true }),
      ta("address", "Address"),
    ],
    labelSql: "name", where: "type='Warehouse'", defaults: { type: "Warehouse" },
  },
  {
    key: "stock_transfers", module: "inventory", label: "Stock transfer", plural: "Internal Transfers",
    numbered: "TRF", lock: ["Posted"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      r("from_warehouse_id", "From", "warehouses", { required: true, list: true, refWhere: "1=1" }),
      r("to_warehouse_id", "To", "warehouses", { required: true, list: true, refWhere: "1=1" }),
      status(["Draft", "Posted"]),
      ta("notes", "Notes"),
    ],
    lines: [r("item_id", "Item", "items"), n("qty", "Qty", { default: 1 })],
    actions: [{ key: "post", label: "Post transfer", from: ["Draft"], style: "primary", confirm: "Post this transfer and move the stock?" }],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "stock_adjustments", module: "inventory", label: "Stock adjustment", plural: "Stock Adjustments",
    numbered: "ADJ", lock: ["Posted"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      r("warehouse_id", "Warehouse", "warehouses", { required: true, list: true, refWhere: "1=1" }),
      t("reason", "Reason", { list: true }),
      status(["Draft", "Posted"]),
    ],
    lines: [r("item_id", "Item", "items"), n("qty", "Qty change (+/-)", { default: 0 })],
    actions: [{ key: "post", label: "Post adjustment", from: ["Draft"], style: "primary", confirm: "Post this adjustment?" }],
    labelSql: "number", sort: "id DESC",
  },

  // ----------------------------------------------------------------- Sales
  {
    key: "quotations", module: "sales", label: "Quotation", plural: "Quotations",
    numbered: "QT", trade: true, print: true, lock: ["Converted"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      r("party_id", "Customer", "customers", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      d("due_date", "Valid until"),
      status(["Draft", "Sent", "Accepted", "Rejected", "Converted"]),
      ...salesTotals(),
      ta("notes", "Notes"),
    ],
    lines: salesLines(),
    actions: [
      { key: "send", label: "Mark as sent", from: ["Draft"], level: "edit" },
      { key: "convert", label: "Convert to sales order", from: ["Draft", "Sent", "Accepted"], style: "primary", level: "edit" },
      { key: "reject", label: "Reject", from: ["Draft", "Sent"], style: "danger" },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "sales_orders", module: "sales", label: "Sales order", plural: "Sales Orders",
    numbered: "SO", trade: true, print: true, lock: ["Invoiced", "Cancelled"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      r("party_id", "Customer", "customers", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      d("due_date", "Delivery date"),
      r("warehouse_id", "Warehouse", "warehouses", { refWhere: "1=1" }),
      status(["Draft", "Confirmed", "Invoiced", "Cancelled"]),
      ...salesTotals(),
      ta("notes", "Notes"),
    ],
    lines: salesLines(),
    actions: [
      { key: "confirm", label: "Confirm order", from: ["Draft"], level: "edit" },
      { key: "convert", label: "Create invoice", from: ["Draft", "Confirmed"], style: "primary", level: "edit" },
      { key: "cancel", label: "Cancel", from: ["Draft", "Confirmed"], style: "danger" },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "sales_invoices", module: "sales", label: "Sales invoice", plural: "Sales Invoices",
    numbered: "INV", trade: true, print: true, lock: ["Posted", "Partially Paid", "Paid", "Credited", "Cancelled"],
    fields: [
      t("number", "Invoice no.", { readonly: true, list: true }),
      r("party_id", "Customer", "customers", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      d("due_date", "Due date", { list: true }),
      r("warehouse_id", "Deliver from", "warehouses", { refWhere: "1=1", help: "Stock is issued from this warehouse when posted" }),
      status(["Draft", "Posted", "Partially Paid", "Paid", "Credited", "Cancelled"]),
      ...salesTotals(),
      m("paid", "Received", { readonly: true, default: 0, list: true }),
      m("credited", "Credit notes", { readonly: true, default: 0 }),
      m("debited", "Debit notes", { readonly: true, default: 0 }),
      m("debit_withheld", "Sales tax withheld on debit notes", { hidden: true, default: 0 }),
      s("fbr_status", "FBR status", ["Not submitted", "Accepted", "Rejected"], { readonly: true, list: true }),
      t("fbr_invoice_no", "FBR invoice no. (IRN)", { readonly: true }),
      t("fbr_submitted_at", "FBR date", { readonly: true }),
      ta("fbr_error", "FBR message", { readonly: true }),
      s("fbr_scenario", "Sandbox scenario", ["", ...FBR_SCENARIOS], { help: "Sandbox only. Blank uses the default scenario from Settings." }),
      ta("notes", "Notes"),
    ],
    lines: salesLines(),
    panel: "fbr",
    actions: [
      { key: "post", label: "Post invoice", from: ["Draft"], style: "primary", confirm: "Post this invoice? Stock and ledger entries will be created." },
      { key: "credit", label: "Create credit note", from: ["Posted", "Partially Paid", "Paid"], level: "edit" },
      { key: "debit", label: "Create debit note", from: ["Posted", "Partially Paid", "Paid"], level: "edit" },
      { key: "cancel", label: "Cancel invoice", from: ["Posted"], style: "danger", hideIf: ["paid", "credited", "debited", "fbr_invoice_no"], confirm: "Cancel this invoice? Its stock and ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "sales_debit_notes", module: "sales", label: "Debit note", plural: "Debit Notes (Extra Charges)",
    numbered: "SDN", trade: true, print: true, lock: ["Posted", "Cancelled"],
    fields: [
      t("number", "Debit note no.", { readonly: true, list: true }),
      r("invoice_id", "Against invoice", "sales_invoices", { required: true, list: true, refWhere: "status IN ('Posted','Partially Paid','Paid')" }),
      r("party_id", "Customer", "customers", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      s("reason", "Reason", FBR_NOTE_REASONS, { list: true, help: "FBR's list of reasons. E.g. undercharged price or extra charges = Change in value of supply. Choose Others and fill in the remarks if none fits." }),
      t("reason_remarks", "Reason remarks", { help: "Required by FBR when the reason is Others." }),
      status(["Draft", "Posted", "Cancelled"]),
      ...salesTotals(),
      s("fbr_status", "FBR status", ["Not submitted", "Accepted", "Rejected"], { readonly: true, list: true }),
      t("fbr_invoice_no", "FBR number", { readonly: true }),
      t("fbr_submitted_at", "FBR date", { readonly: true }),
      ta("fbr_error", "FBR message", { readonly: true }),
      s("fbr_scenario", "Sandbox scenario", ["", ...FBR_SCENARIOS], { help: "Sandbox only. Blank uses the default scenario from Settings." }),
      ta("notes", "Notes"),
    ],
    lines: salesLines(),
    panel: "fbr",
    actions: [
      { key: "post", label: "Post debit note", from: ["Draft"], style: "primary", confirm: "Post this debit note? The customer will owe this extra amount on the invoice." },
      { key: "cancel", label: "Cancel debit note", from: ["Posted"], style: "danger", hideIf: ["fbr_invoice_no"], confirm: "Cancel this debit note? Its ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "credit_notes", module: "sales", label: "Credit note", plural: "Credit Notes (Sales Returns)",
    numbered: "CN", trade: true, print: true, lock: ["Posted", "Cancelled"],
    fields: [
      t("number", "Credit note no.", { readonly: true, list: true }),
      r("invoice_id", "Against invoice", "sales_invoices", { required: true, list: true, refWhere: "status IN ('Posted','Partially Paid','Paid')" }),
      r("party_id", "Customer", "customers", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      s("reason", "Reason", ["Goods returned", "Price reduction / discount", "Damaged goods", "Billing mistake", "Other"], { list: true }),
      s("restock", "Goods come back into stock?", ["Yes", "No"], { help: "Yes adds the returned quantity back into the warehouse at its original cost." }),
      r("warehouse_id", "Return into", "warehouses", { refWhere: "1=1" }),
      s("refund_from", "Refund any excess from", ["Bank", "Cash"], { help: "If the customer already paid more than is now owed, the difference is refunded from this account." }),
      status(["Draft", "Posted", "Cancelled"]),
      ...salesTotals(true),
      m("refunded", "Refunded", { readonly: true, default: 0 }),
      ta("notes", "Notes"),
    ],
    lines: salesLines(),
    actions: [
      { key: "post", label: "Post credit note", from: ["Draft"], style: "primary", confirm: "Post this credit note? The invoice balance, ledger and (if chosen) stock will be updated." },
      { key: "cancel", label: "Cancel credit note", from: ["Posted"], style: "danger", confirm: "Cancel this credit note? Its stock and ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "receipts", module: "sales", label: "Payment received", plural: "Payment Recovery",
    numbered: "RCT",
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      r("invoice_id", "Invoice", "sales_invoices", { required: true, list: true, refWhere: "status IN ('Posted','Partially Paid')" }),
      m("amount", "Amount", { required: true, list: true }),
      s("method", "Method", ["Cash", "Bank", "Cheque"], { list: true }),
      t("reference", "Reference / cheque no."),
      status(["Draft", "Posted", "Reversed"]),
    ],
    lock: ["Posted", "Reversed"],
    actions: [
      { key: "post", label: "Post receipt", from: ["Draft"], style: "primary" },
      { key: "reverse", label: "Reverse receipt", from: ["Posted"], style: "danger", confirm: "Reverse this receipt (e.g. a bounced cheque)? The invoice becomes unpaid by this amount again." },
    ],
    labelSql: "number", sort: "id DESC",
  },

  // ----------------------------------------------------------- Procurement
  {
    key: "vendors", module: "procurement", label: "Vendor", plural: "Vendors",
    fields: [
      t("name", "Name", { required: true, list: true }),
      phone("phone", "Phone", { list: true }),
      { name: "email", label: "Email", type: "email" },
      t("ntn", "NTN / Tax ID", { list: true }),
      s("registration_type", "Sales tax registration", ["Registered", "Unregistered"], { help: "Used in the IRIS purchase export." }),
      s("province", "Province", FBR_PROVINCES, { help: "Supplier's province, used in the IRIS purchase export." }),
      t("city", "City", { list: true }),
      ta("address", "Address"),
    ],
    labelSql: "name", searchFields: ["name", "phone", "ntn"], panel: "vendor",
  },
  {
    key: "purchase_orders", module: "procurement", label: "Purchase order", plural: "Purchase Orders",
    numbered: "PO", trade: true, print: true, lock: ["Pending Approval", "Approved", "Billed", "Rejected"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      r("party_id", "Vendor", "vendors", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      d("due_date", "Expected delivery"),
      r("warehouse_id", "Receive into", "warehouses", { refWhere: "1=1" }),
      status(["Draft", "Pending Approval", "Approved", "Rejected", "Billed"]),
      ...tradeTotals(),
      ta("notes", "Notes"),
    ],
    lines: tradeLines(),
    actions: [
      { key: "submit", label: "Submit for approval", from: ["Draft"], style: "primary", level: "edit" },
      { key: "approve", label: "Approve", from: ["Pending Approval"], style: "primary" },
      { key: "reject", label: "Reject", from: ["Pending Approval"], style: "danger" },
      { key: "convert", label: "Create purchase bill", from: ["Approved"], style: "primary", level: "edit" },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "purchase_bills", module: "procurement", label: "Purchase bill", plural: "Purchase Bills",
    numbered: "BILL", trade: true, print: true, lock: ["Posted", "Partially Paid", "Paid", "Credited", "Cancelled"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      r("party_id", "Vendor", "vendors", { required: true, list: true }),
      t("vendor_ref", "Vendor invoice no."),
      d("date", "Date", { required: true, list: true }),
      d("due_date", "Due date", { list: true }),
      r("warehouse_id", "Receive into", "warehouses", { refWhere: "1=1" }),
      status(["Draft", "Posted", "Partially Paid", "Paid", "Credited", "Cancelled"]),
      ...tradeTotals(),
      m("paid", "Paid", { readonly: true, default: 0, list: true }),
      m("credited", "Purchase returns", { readonly: true, default: 0 }),
      ta("notes", "Notes"),
    ],
    lines: tradeLines(),
    actions: [
      { key: "post", label: "Post bill", from: ["Draft"], style: "primary", confirm: "Post this bill? Stock (cost) and ledger entries will be created." },
      { key: "return", label: "Create purchase return", from: ["Posted", "Partially Paid", "Paid"], level: "edit" },
      { key: "cancel", label: "Cancel bill", from: ["Posted"], style: "danger", hideIf: ["paid", "credited"], confirm: "Cancel this bill? Its stock and ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "purchase_returns", module: "procurement", label: "Purchase return", plural: "Purchase Returns (Debit Notes)",
    numbered: "DN", trade: true, print: true, lock: ["Posted", "Cancelled"],
    fields: [
      t("number", "Debit note no.", { readonly: true, list: true }),
      r("bill_id", "Against bill", "purchase_bills", { required: true, list: true, refWhere: "status IN ('Posted','Partially Paid','Paid')" }),
      r("party_id", "Vendor", "vendors", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      s("reason", "Reason", ["Goods returned", "Price reduction / discount", "Damaged goods", "Billing mistake", "Other"], { list: true }),
      s("restock", "Goods sent back to vendor?", ["Yes", "No"], { help: "Yes removes the returned quantity from the warehouse." }),
      r("warehouse_id", "Return from", "warehouses", { refWhere: "1=1" }),
      s("refund_from", "Refund received into", ["Bank", "Cash"], { help: "If we already paid more than we now owe, the vendor's refund goes into this account." }),
      status(["Draft", "Posted", "Cancelled"]),
      ...returnTotals(),
      m("refunded", "Refund due from vendor", { readonly: true, default: 0 }),
      ta("notes", "Notes"),
    ],
    lines: tradeLines(),
    actions: [
      { key: "post", label: "Post purchase return", from: ["Draft"], style: "primary", confirm: "Post this purchase return? The bill balance, ledger and (if chosen) stock will be updated." },
      { key: "cancel", label: "Cancel purchase return", from: ["Posted"], style: "danger", confirm: "Cancel this purchase return? Its stock and ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "vendor_payments", module: "procurement", label: "Vendor payment", plural: "Vendor Payments",
    numbered: "PAY", lock: ["Posted", "Reversed"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      r("bill_id", "Bill", "purchase_bills", { required: true, list: true, refWhere: "status IN ('Posted','Partially Paid')" }),
      m("amount", "Amount", { required: true, list: true }),
      s("method", "Method", ["Cash", "Bank", "Cheque"], { list: true }),
      t("reference", "Reference"),
      status(["Draft", "Posted", "Reversed"]),
    ],
    actions: [
      { key: "post", label: "Post payment", from: ["Draft"], style: "primary" },
      { key: "reverse", label: "Reverse payment", from: ["Posted"], style: "danger", confirm: "Reverse this payment? The bill becomes unpaid by this amount again." },
    ],
    labelSql: "number", sort: "id DESC",
  },

  // --------------------------------------------------------- Manufacturing
  {
    key: "boms", module: "manufacturing", label: "Bill of materials", plural: "Bills of Materials (BOM)",
    fields: [
      t("name", "BOM name", { required: true, list: true }),
      r("item_id", "Finished product", "items", { required: true, list: true }),
      n("output_qty", "Output qty", { default: 1, list: true }),
      ta("notes", "Notes"),
    ],
    lines: [r("item_id", "Component", "items"), n("qty", "Qty needed", { default: 1 })],
    linesLabel: "Components", labelSql: "name",
  },
  {
    key: "production_orders", module: "manufacturing", label: "Production order", plural: "Production Orders",
    numbered: "PRD", lock: ["Completed"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      r("bom_id", "BOM", "boms", { required: true, list: true }),
      n("qty", "Quantity to produce", { required: true, default: 1, list: true }),
      r("warehouse_id", "Warehouse", "warehouses", { required: true, refWhere: "1=1" }),
      m("labor_cost", "Labor cost", { default: 0 }),
      m("overhead_cost", "Overhead cost", { default: 0 }),
      m("material_cost", "Material cost", { readonly: true, default: 0 }),
      m("total_cost", "Total job cost", { readonly: true, default: 0, list: true }),
      m("unit_cost", "Cost per unit", { readonly: true, default: 0 }),
      status(["Planned", "In Progress", "Completed"]),
    ],
    actions: [
      { key: "start", label: "Start production", from: ["Planned"], level: "edit" },
      { key: "complete", label: "Complete production", from: ["Planned", "In Progress"], style: "primary", confirm: "Complete? Raw materials are consumed and finished goods added to stock." },
    ],
    labelSql: "number", sort: "id DESC", panel: "production",
  },

  // ------------------------------------------------------------ Accounting
  {
    key: "accounts", module: "accounting", label: "Account", plural: "Chart of Accounts",
    fields: [
      t("code", "Code", { required: true, list: true }),
      t("name", "Account name", { required: true, list: true }),
      s("type", "Type", ["Asset", "Liability", "Equity", "Income", "Expense"], { list: true }),
    ],
    labelSql: "code || ' - ' || name", searchFields: ["code", "name"], sort: "code",
  },
  {
    key: "journal_entries", module: "accounting", label: "Journal entry", plural: "Journal Entries (General Ledger)",
    numbered: "JE", lock: ["Posted"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      t("memo", "Memo", { list: true }),
      t("source", "Source", { readonly: true, list: true }),
      status(["Draft", "Posted"]),
      m("total_debit", "Total debit", { readonly: true, list: true }),
      t("reversed_by", "Reversed by", { readonly: true }),
    ],
    lines: [r("account_id", "Account", "accounts"), m("debit", "Debit", { default: 0 }), m("credit", "Credit", { default: 0 }), t("memo", "Memo")],
    actions: [
      { key: "post", label: "Post entry", from: ["Draft"], style: "primary", confirm: "Post? Debits must equal credits." },
      { key: "reverse", label: "Reverse entry", from: ["Posted"], style: "danger", onlyIf: { source: "Manual" }, hideIf: ["reversed_by"], confirm: "Post an opposite entry dated today that cancels this one?" },
    ],
    labelSql: "number", sort: "id DESC",
  },
  {
    key: "bank_reconciliations", module: "accounting", label: "Bank reconciliation", plural: "Bank Reconciliation",
    numbered: "BR", lock: ["Completed"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      r("account_id", "Bank / cash account", "accounts", { required: true, list: true, refWhere: "type='Asset'", help: "Usually 1010 Bank Account. Add one account per bank under Chart of Accounts if you have several." }),
      d("statement_date", "Statement date", { required: true, list: true }),
      m("statement_balance", "Closing balance on the bank statement", { required: true, list: true, help: "Overdrawn? Enter it as a negative number." }),
      m("opening_balance", "Last reconciled balance", { readonly: true, default: 0 }),
      m("cleared_balance", "Cleared balance", { readonly: true, default: 0 }),
      m("difference", "Difference", { readonly: true, default: 0, list: true }),
      status(["Draft", "Completed"]),
      ta("notes", "Notes"),
    ],
    panel: "bankrec",
    actions: [
      { key: "complete", label: "Complete reconciliation", from: ["Draft"], style: "primary", level: "edit", confirm: "Complete this reconciliation? The ticked items are marked as cleared." },
      { key: "reopen", label: "Reopen", from: ["Completed"], style: "danger", confirm: "Reopen this reconciliation so its ticks can be changed?" },
    ],
    labelSql: "number", sort: "statement_date DESC, id DESC",
  },
  {
    key: "budgets", module: "accounting", label: "Budget", plural: "Budget Management",
    fields: [
      t("period", "Month (YYYY-MM)", { required: true, list: true, help: "e.g. 2026-11" }),
      r("account_id", "Account", "accounts", { required: true, list: true }),
      m("amount", "Budget amount", { required: true, list: true }),
      t("note", "Note"),
    ],
    labelSql: "period", sort: "period DESC",
  },

  // -------------------------------------------------------------------- HR
  {
    key: "shifts", module: "hr", label: "Shift", plural: "Shift Management",
    fields: [
      t("name", "Shift name", { required: true, list: true }),
      t("start_time", "Start (HH:MM)", { list: true, default: "09:00" }),
      t("end_time", "End (HH:MM)", { list: true, default: "18:00" }),
      n("grace_minutes", "Grace minutes", { default: 15 }),
    ],
    labelSql: "name",
  },
  {
    key: "employees", module: "hr", label: "Employee", plural: "Employees",
    fields: [
      t("code", "Employee code", { required: true, list: true }),
      t("name", "Name", { required: true, list: true }),
      t("cnic", "CNIC / ID"),
      phone("phone", "Phone"),
      t("designation", "Designation", { list: true }),
      t("department", "Department", { list: true }),
      d("join_date", "Joining date"),
      r("shift_id", "Shift", "shifts"),
      m("basic_salary", "Basic salary", { default: 0, list: true }),
      m("allowances", "Allowances", { default: 0 }),
      n("tax_percent", "Tax / deductions %", { default: 0 }),
      s("status", "Status", ["Active", "Inactive"], { list: true }),
    ],
    labelSql: "code || ' - ' || name", searchFields: ["code", "name", "department"],
  },
  {
    key: "attendance", module: "hr", label: "Attendance", plural: "Attendance",
    fields: [
      r("employee_id", "Employee", "employees", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      s("status", "Status", ["Present", "Absent", "Late", "On Leave"], { list: true }),
      t("check_in", "Check in (HH:MM)", { list: true }),
      t("check_out", "Check out (HH:MM)", { list: true }),
    ],
    labelSql: "date", sort: "date DESC, id DESC",
  },
  {
    key: "leave_requests", module: "hr", label: "Leave request", plural: "Leave Management",
    lock: ["Approved", "Rejected"],
    fields: [
      r("employee_id", "Employee", "employees", { required: true, list: true }),
      s("type", "Leave type", ["Annual", "Sick", "Casual", "Unpaid"], { list: true }),
      d("from_date", "From", { required: true, list: true }),
      d("to_date", "To", { required: true, list: true }),
      n("days", "Days", { default: 1, list: true }),
      ta("reason", "Reason"),
      status(["Pending", "Approved", "Rejected"]),
    ],
    actions: [
      { key: "approve", label: "Approve", from: ["Pending"], style: "primary" },
      { key: "reject", label: "Reject", from: ["Pending"], style: "danger" },
    ],
    labelSql: "id", sort: "id DESC",
  },
  {
    key: "payroll_runs", module: "hr", label: "Payroll run", plural: "Payroll",
    numbered: "PR", lock: ["Posted", "Paid"],
    fields: [
      t("number", "Number", { readonly: true, list: true }),
      t("period", "Month (YYYY-MM)", { required: true, list: true }),
      status(["Draft", "Posted", "Paid"]),
      m("gross", "Gross", { readonly: true, list: true }),
      m("deductions", "Deductions", { readonly: true, list: true }),
      m("net", "Net payable", { readonly: true, list: true }),
    ],
    lines: [
      r("employee_id", "Employee", "employees"),
      m("basic", "Basic"), m("allowances", "Allowances"),
      n("absent_days", "Absent days"),
      m("deductions", "Deductions"), m("net", "Net pay"),
    ],
    linesLabel: "Payslips", linesReadonly: true,
    actions: [
      { key: "generate", label: "Generate payslips", from: ["Draft"], style: "primary", level: "edit" },
      { key: "post", label: "Post payroll", from: ["Draft"], confirm: "Post payroll to the ledger?" },
      { key: "pay", label: "Mark as paid", from: ["Posted"], style: "primary" },
    ],
    labelSql: "number", sort: "id DESC",
  },

  // ------------------------------------------------------------- Projects
  {
    key: "projects", module: "projects", label: "Project", plural: "Planning & Scheduling (Projects)",
    numbered: "PRJ",
    fields: [
      t("number", "Code", { readonly: true, list: true }),
      t("name", "Project name", { required: true, list: true }),
      r("customer_id", "Customer", "customers", { list: true }),
      d("start_date", "Start", { list: true }),
      d("end_date", "End", { list: true }),
      m("budget", "Project budget", { default: 0, list: true }),
      s("status", "Status", ["Planning", "Active", "On Hold", "Completed"], { list: true }),
      ta("notes", "Notes"),
    ],
    labelSql: "number || ' - ' || name", searchFields: ["number", "name"], panel: "project", sort: "id DESC",
  },
  {
    key: "tasks", module: "projects", label: "Task", plural: "Tasks",
    fields: [
      r("project_id", "Project", "projects", { required: true, list: true }),
      t("title", "Task", { required: true, list: true }),
      r("employee_id", "Assigned to", "employees", { list: true }),
      d("start_date", "Start"),
      d("due_date", "Due", { list: true }),
      n("progress", "Progress %", { default: 0, list: true }),
      s("status", "Status", ["To Do", "In Progress", "Done"], { list: true }),
    ],
    labelSql: "title", sort: "due_date",
  },
  {
    key: "boq_items", module: "projects", label: "BOQ item", plural: "BOQ (Bill of Quantities)",
    fields: [
      r("project_id", "Project", "projects", { required: true, list: true }),
      t("item_no", "Item no.", { list: true }),
      t("description", "Description", { required: true, list: true }),
      t("unit", "Unit", { list: true }),
      n("qty", "Qty", { default: 1, list: true }),
      m("rate", "Rate", { default: 0, list: true }),
      m("amount", "Amount", { readonly: true, list: true }),
    ],
    labelSql: "description",
  },
  {
    key: "time_entries", module: "projects", label: "Time entry", plural: "Time Tracking",
    fields: [
      r("project_id", "Project", "projects", { required: true, list: true }),
      r("employee_id", "Employee", "employees", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      n("hours", "Hours", { required: true, list: true }),
      m("hourly_rate", "Hourly rate", { default: 0 }),
      m("cost", "Cost", { readonly: true, list: true }),
      t("description", "Work done"),
    ],
    labelSql: "date", sort: "date DESC",
  },
  {
    key: "project_expenses", module: "projects", label: "Project expense", plural: "Project Expenses",
    fields: [
      r("project_id", "Project", "projects", { required: true, list: true }),
      d("date", "Date", { required: true, list: true }),
      t("description", "Description", { required: true, list: true }),
      m("amount", "Amount", { required: true, list: true }),
    ],
    labelSql: "description", sort: "date DESC",
  },

  // --------------------------------------------------------------- Assets
  {
    key: "assets", module: "assets", label: "Asset", plural: "Asset Registration",
    numbered: "AST",
    fields: [
      t("number", "Asset no.", { readonly: true, list: true }),
      t("name", "Asset name", { required: true, list: true }),
      t("category", "Category", { list: true }),
      d("purchase_date", "Purchase date", { required: true, list: true }),
      m("cost", "Cost", { required: true, list: true }),
      m("salvage_value", "Salvage value", { default: 0 }),
      n("life_years", "Useful life (years)", { default: 5 }),
      s("funding", "Paid from", ["Bank", "Cash", "Owner's Capital", "Payable"], { help: "Used for the purchase journal when the asset is first registered. Cost cannot be edited afterwards; use Asset Revaluation." }),
      m("accumulated_depreciation", "Accumulated depreciation", { readonly: true, default: 0, list: true }),
      m("book_value", "Book value", { readonly: true, default: 0, list: true }),
      t("location", "Location"),
      s("status", "Status", ["Active", "Disposed"], { readonly: true, list: true }),
    ],
    listActions: [{ key: "depreciate_all", label: "Run depreciation for this month", style: "primary", confirm: "Post one month of depreciation for all active assets?" }],
    labelSql: "number || ' - ' || name", searchFields: ["number", "name", "category"], sort: "id DESC",
  },
  {
    key: "asset_depreciations", module: "assets", label: "Depreciation", plural: "Depreciation",
    noCreate: true,
    fields: [
      r("asset_id", "Asset", "assets", { list: true }),
      t("period", "Month", { list: true }),
      m("amount", "Amount", { list: true }),
    ],
    labelSql: "period", sort: "id DESC",
  },
  {
    key: "asset_disposals", module: "assets", label: "Asset disposal", plural: "Asset Disposal",
    lock: ["Posted"],
    fields: [
      r("asset_id", "Asset", "assets", { required: true, list: true, refWhere: "status='Active'" }),
      d("date", "Date", { required: true, list: true }),
      m("sale_price", "Sale price", { default: 0, list: true }),
      s("method", "Received in", ["Cash", "Bank"]),
      m("gain_loss", "Gain / (loss)", { readonly: true, list: true }),
      status(["Draft", "Posted"]),
    ],
    actions: [{ key: "post", label: "Post disposal", from: ["Draft"], style: "primary", confirm: "Dispose this asset?" }],
    labelSql: "id", sort: "id DESC",
  },
  {
    key: "asset_revaluations", module: "assets", label: "Asset revaluation", plural: "Asset Revaluation",
    lock: ["Posted"],
    fields: [
      r("asset_id", "Asset", "assets", { required: true, list: true, refWhere: "status='Active'" }),
      d("date", "Date", { required: true, list: true }),
      m("new_value", "New book value", { required: true, list: true }),
      m("difference", "Change", { readonly: true, list: true }),
      status(["Draft", "Posted"]),
    ],
    actions: [{ key: "post", label: "Post revaluation", from: ["Draft"], style: "primary" }],
    labelSql: "id", sort: "id DESC",
  },

  // ------------------------------------------------------------------ POS
  {
    key: "outlets", table: "warehouses", module: "pos", label: "Outlet", plural: "Multi Outlet Setup",
    fields: [
      t("name", "Outlet name", { required: true, list: true }),
      s("type", "Type", ["Outlet", "Warehouse"], { list: true }),
      ta("address", "Address"),
    ],
    labelSql: "name", where: "type='Outlet'", defaults: { type: "Outlet" },
  },
  {
    key: "pos_sales", module: "pos", label: "POS sale", plural: "Retail Billing (POS Sales)",
    numbered: "POS", noCreate: true, print: true, lock: ["Completed", "Partially Refunded", "Refunded"],
    fields: [
      t("number", "Receipt no.", { readonly: true, list: true }),
      d("date", "Date", { list: true }),
      r("warehouse_id", "Outlet", "warehouses", { list: true, refWhere: "1=1" }),
      t("customer_name", "Customer"),
      s("method", "Payment", ["Cash", "Card", "Bank"], { list: true }),
      m("subtotal", "Subtotal", { readonly: true }),
      m("discount", "Discount", { default: 0 }),
      m("tax_amount", "Tax", { readonly: true }),
      m("total", "Total", { readonly: true, list: true }),
      m("refunded", "Refunded", { readonly: true, default: 0, list: true }),
      status(["Completed", "Partially Refunded", "Refunded"]),
    ],
    lines: tradeLines(),
    actions: [{ key: "refund", label: "Refund / return items", from: ["Completed", "Partially Refunded"], level: "edit" }],
    labelSql: "number", searchFields: ["number", "customer_name"], sort: "id DESC",
  },
  {
    key: "pos_returns", module: "pos", label: "POS refund", plural: "POS Refunds",
    numbered: "RFD", trade: true, print: true, lock: ["Posted", "Cancelled"],
    fields: [
      t("number", "Refund no.", { readonly: true, list: true }),
      r("sale_id", "Against POS sale", "pos_sales", { required: true, list: true, refWhere: "status IN ('Completed','Partially Refunded')" }),
      t("customer_name", "Customer", { readonly: true }),
      d("date", "Date", { required: true, list: true }),
      s("reason", "Reason", ["Goods returned", "Damaged goods", "Wrong item", "Overcharged", "Other"], { list: true }),
      s("restock", "Goods come back into stock?", ["Yes", "No"], { help: "Yes puts the returned items back into the outlet at their original cost. Choose No for damaged goods you will throw away." }),
      r("warehouse_id", "Return into outlet", "warehouses", { refWhere: "1=1" }),
      s("method", "Refund paid by", ["Cash", "Card", "Bank"], { list: true, help: "Cash comes out of Cash in Hand; Card and Bank out of the Bank Account." }),
      status(["Draft", "Posted", "Cancelled"]),
      ...returnTotals(),
      ta("notes", "Notes"),
    ],
    lines: tradeLines(),
    actions: [
      { key: "post", label: "Post refund", from: ["Draft"], style: "primary", confirm: "Post this refund? The money is paid out and (if chosen) the goods go back into stock." },
      { key: "cancel", label: "Cancel refund", from: ["Posted"], style: "danger", confirm: "Cancel this refund? Its stock and ledger entries will be reversed. This cannot be undone." },
    ],
    labelSql: "number", sort: "id DESC",
  },
];

function phone(name: string, label: string, o: O = {}): Field {
  return { name, label, type: "phone", ...o };
}

export const entityMap: Record<string, Entity> = Object.fromEntries(ENTITIES.map((e) => [e.key, e]));
export const tableOf = (e: Entity) => e.table ?? e.key;
export const entitiesOf = (module: string) =>
  ENTITIES.filter((e) => e.module === module || e.also?.includes(module));

// Chart of accounts seeded for every new company.
export const DEFAULT_ACCOUNTS: [string, string, string][] = [
  ["1000", "Cash in Hand", "Asset"],
  ["1010", "Bank Account", "Asset"],
  ["1100", "Accounts Receivable", "Asset"],
  ["1200", "Inventory", "Asset"],
  ["1500", "Fixed Assets", "Asset"],
  ["1590", "Accumulated Depreciation", "Asset"],
  ["2000", "Accounts Payable", "Liability"],
  ["2100", "Sales Tax (Payable)", "Liability"],
  ["2110", "FED Payable", "Liability"],
  ["2200", "Salaries Payable", "Liability"],
  ["2210", "Payroll Deductions Payable", "Liability"],
  ["3000", "Owner's Capital", "Equity"],
  ["3100", "Retained Earnings", "Equity"],
  ["3200", "Revaluation Surplus", "Equity"],
  ["4000", "Sales Revenue", "Income"],
  ["4100", "Sales Returns & Allowances", "Income"],
  ["4900", "Gain on Asset Disposal", "Income"],
  ["5000", "Cost of Goods Sold", "Expense"],
  ["5200", "Production Costs Absorbed", "Expense"],
  ["6000", "Salaries Expense", "Expense"],
  ["6100", "Depreciation Expense", "Expense"],
  ["6200", "General Expenses", "Expense"],
  ["6900", "Loss on Asset Disposal", "Expense"],
];
