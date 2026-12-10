// Builds a realistic DEMO company ("Demo Traders") in its own database (data/demo.db) using the app's
// real business logic, so ledger, stock and taxes are consistent. Never touches your real data.
//   npx tsx scripts/seed-demo.mts            (creates data/demo.db; refuses to overwrite an existing one)
//   npx tsx scripts/seed-demo.mts --reset    (deletes data/demo.db first)
// Prints the logins it created and writes them to tmp/demo-share/credentials.txt.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

process.env.ERP_DB_FILE = "demo.db";
// A fixed demo-only key: the demo's saved (practice) FBR token is encrypted with it.
// Use the same value as FBR_ENC_KEY when you start the demo server (scripts/demo-server.mjs does).
process.env.FBR_ENC_KEY = process.env.FBR_ENC_KEY || "d3adbeef".repeat(8);

const dbPath = path.join(process.cwd(), "data", "demo.db");
if (process.argv.includes("--reset")) for (const s of ["", "-wal", "-shm"]) fs.rmSync(dbPath + s, { force: true });
else if (fs.existsSync(dbPath)) { console.error("data/demo.db already exists. Use --reset to rebuild it."); process.exit(1); }

const { createCompanyWithAdmin, hashPassword } = await import("../lib/auth");
const { saveRow, entityOrThrow } = await import("../lib/crud");
const { runAction, runListAction, posCheckout, postAssetAcquisition } = await import("../lib/posting");
const { all, get, run } = await import("../lib/db");
const { encryptSecret } = await import("../lib/secret");
const { localDate } = await import("../lib/format");
const { PERM_MODULES } = await import("../lib/permissions");

type Row = Record<string, any>;
const today = new Date();
const ago = (days: number) => { const d = new Date(today); d.setDate(d.getDate() - days); return localDate(d); };
const month = (back: number) => { const d = new Date(today.getFullYear(), today.getMonth() - back, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

const password = "Demo-" + crypto.randomBytes(6).toString("base64url") + "7";
const company = createCompanyWithAdmin({ company: "Demo Traders (Pvt) Ltd", name: "Demo Admin", email: "admin@demo.test", password });
const co = company.companyId;

function make(key: string, values: Row, lines: Row[] = []): number {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== null) fd.set(k, String(v));
  return saveRow(co, entityOrThrow(key), null, { data: fd, lines });
}
const act = (key: string, id: number, action: string) => runAction(co, key, id, action);
const step = (label: string, fn: () => void) => { try { fn(); } catch (e) { console.error(`! ${label}: ${(e as Error).message}`); throw e; } };

// ---------------------------------------------------------------- company
run(`UPDATE companies SET ntn='1234567', address='Plot 12, Industrial Estate, Lahore', phone='042-35001234', province='PUNJAB', further_tax_percent=4 WHERE id=?`, co);
// Practice FBR: the demo is started with FBR_BASE_URL pointing at the local practice gateway, so nothing reaches the real FBR.
run(`UPDATE companies SET fbr_env='sandbox', fbr_token_enc=? WHERE id=?`, encryptSecret("MOCK-TOKEN-1234567890"), co);
const wh = get<Row>(`SELECT id FROM warehouses WHERE company_id=? ORDER BY id LIMIT 1`, co)!.id as number;
const acc = (code: string) => get<Row>(`SELECT id FROM accounts WHERE company_id=? AND code=?`, co, code)!.id as number;

// ------------------------------------------------------------------ items
const items: Record<string, number> = {};
const itemInfo: Record<string, Row> = {};
step("items", () => {
  const defs: [string, string, string, number, number, string, number?, string?, string?][] = [
    // code, name, type, price, tax%, hs, fed%, barcode, sale type
    ["CHR-01", "Office Chair", "Finished good", 18500, 18, "9401.3000"],
    ["LMP-01", "LED Desk Lamp", "Stock item", 3200, 18, "9405.2100"],
    ["MSE-01", "Wireless Mouse", "Stock item", 1450, 18, "8471.6040", 0, "6001234500011"],
    ["STD-01", "Laptop Stand", "Stock item", 2800, 18, "8302.4190", 0, "6001234500012"],
    ["CBL-01", "USB-C Cable 1m", "Stock item", 650, 18, "8544.4200", 0, "6001234500013"],
    ["FAN-01", "Pedestal Fan", "Stock item", 11000, 18, "8414.5100", 5, "6001234500014"],
    ["STL-01", "Steel Sheet 2mm", "Raw material", 0, 18, "7208.5100"],
    ["SCR-01", "Screw Pack (100)", "Raw material", 0, 18, "7318.1500"],
    ["SRV-01", "Delivery & Installation", "Service", 1500, 0, "9806.0000", 0, "", "Exempt goods"],
  ];
  for (const [code, name, type, price, tax, hs, fed, barcode, sale] of defs) {
    items[code] = make("items", {
      code, name, type, sale_price: price, tax_percent: tax, hs_code: hs, fed_percent: fed ?? 0, barcode: barcode ?? "", category: type === "Service" ? "Services" : "Office & Electronics",
      unit: "Pcs", reorder_level: type === "Stock item" ? 10 : 0, fbr_uom: "Numbers, pieces, units", fbr_sale_type: sale ?? "Goods at standard rate (default)",
    });
    itemInfo[code] = { tax, fed: fed ?? 0 };
  }
});
/** A document line from an item code with its default taxes. */
const L = (code: string, qty: number, rate: number, tax?: number): Row =>
  ({ item_id: items[code], description: "", qty, rate, tax_percent: tax ?? itemInfo[code].tax, fed_percent: itemInfo[code].fed, extra_percent: 0 });

// -------------------------------------------------------- parties & stores
const cust: Record<string, number> = {};
const vend: Record<string, number> = {};
const outlet = make("outlets", { name: "Mall Road Shop", address: "Mall Road, Lahore" });
step("parties", () => {
  cust.ali = make("customers", { name: "Ali Stores", phone: "0300-1234567", ntn: "3456789", registration_type: "Registered", province: "SINDH", city: "Karachi", address: "45 Tariq Road, Karachi", credit_limit: 300000 });
  cust.edu = make("customers", { name: "Punjab Education Department", phone: "042-99200000", ntn: "9988776", registration_type: "Registered", province: "PUNJAB", city: "Lahore", address: "Civil Secretariat, Lahore", st_withholding_percent: 20, credit_limit: 2000000 });
  cust.walk = make("customers", { name: "Walk-in Buyer", registration_type: "Unregistered", province: "PUNJAB", city: "Lahore", address: "Anarkali Bazaar, Lahore" });
  cust.khi = make("customers", { name: "Karachi Electronics", phone: "021-34567890", ntn: "1122334", registration_type: "Registered", province: "SINDH", city: "Karachi", address: "Saddar, Karachi", credit_limit: 500000 });
  vend.ks = make("vendors", { name: "Karachi Supplies", phone: "021-35550000", ntn: "2345678", registration_type: "Registered", province: "SINDH", city: "Karachi", address: "SITE Area, Karachi" });
  vend.lp = make("vendors", { name: "Lahore Plastics", ntn: "4455667", registration_type: "Registered", province: "PUNJAB", city: "Lahore", address: "Kot Lakhpat, Lahore" });
  vend.gm = make("vendors", { name: "Gujranwala Metals", registration_type: "Unregistered", province: "PUNJAB", city: "Gujranwala", address: "GT Road, Gujranwala" });
});

// -------------------------------------------------- opening cash and capital
step("capital", () => {
  const je = make("journal_entries", { date: ago(40), memo: "Owner's capital introduced" }, [
    { account_id: acc("1010"), debit: 9000000, credit: 0, memo: "Capital to bank" },
    { account_id: acc("3000"), debit: 0, credit: 9000000, memo: "Owner's capital" },
  ]);
  act("journal_entries", je, "post");
});

// --------------------------------------------------------------- purchases
const bills: Record<string, number> = {};
step("purchases", () => {
  bills.b1 = make("purchase_bills", { party_id: vend.ks, vendor_ref: "KS-9001", date: ago(25), due_date: ago(-5), warehouse_id: wh }, [
    L("MSE-01", 60, 900), L("STD-01", 40, 1700), L("CBL-01", 200, 350), L("LMP-01", 30, 2000), L("FAN-01", 12, 7000),
  ]);
  act("purchase_bills", bills.b1, "post");
  bills.b2 = make("purchase_bills", { party_id: vend.gm, vendor_ref: "GM-114", date: ago(22), due_date: ago(-8), warehouse_id: wh }, [
    L("STL-01", 120, 450, 0), L("SCR-01", 150, 120, 0),
  ]);
  act("purchase_bills", bills.b2, "post");
  const pay = make("vendor_payments", { date: ago(15), bill_id: bills.b1, amount: 150000, method: "Bank", reference: "Cheque 004512" });
  act("vendor_payments", pay, "post");
  const po = make("purchase_orders", { party_id: vend.lp, date: ago(2), warehouse_id: wh }, [L("LMP-01", 40, 2050)]);
  act("purchase_orders", po, "submit");
});

// ------------------------------------------------------------- manufacturing
step("production", () => {
  const bom = make("boms", { name: "Office Chair standard", item_id: items["CHR-01"], output_qty: 1 }, [
    { item_id: items["STL-01"], qty: 2 }, { item_id: items["SCR-01"], qty: 1 },
  ]);
  const po = make("production_orders", { date: ago(18), bom_id: bom, qty: 25, warehouse_id: wh, labor_cost: 12000, overhead_cost: 6000 });
  act("production_orders", po, "complete");
});

// ------------------------------------------------------------------- sales
const inv: Record<string, number> = {};
step("sales", () => {
  inv.i1 = make("sales_invoices", { party_id: cust.ali, date: ago(17), due_date: ago(-13), warehouse_id: wh }, [L("MSE-01", 10, 1450), L("STD-01", 5, 2800), L("SRV-01", 1, 1500)]);
  act("sales_invoices", inv.i1, "post");
  act("receipts", make("receipts", { date: ago(10), invoice_id: inv.i1, amount: 20000, method: "Bank", reference: "TT-88123" }), "post");
  inv.i2 = make("sales_invoices", { party_id: cust.edu, date: ago(14), due_date: ago(-16), warehouse_id: wh, notes: "Supply order 77/2026" }, [L("CHR-01", 5, 18500), L("SRV-01", 1, 1500)]);
  act("sales_invoices", inv.i2, "post");
  inv.i3 = make("sales_invoices", { party_id: cust.walk, date: ago(10), due_date: ago(10), warehouse_id: wh }, [L("FAN-01", 2, 11000)]);
  act("sales_invoices", inv.i3, "post");
  // Paid in full in cash: further tax (unregistered buyer) and FED are already in the invoice total.
  const total3 = get<Row>(`SELECT total FROM sales_invoices WHERE id=?`, inv.i3)!.total as number;
  act("receipts", make("receipts", { date: ago(10), invoice_id: inv.i3, amount: total3, method: "Cash" }), "post");
  inv.i4 = make("sales_invoices", { party_id: cust.khi, date: ago(8), due_date: ago(2), warehouse_id: wh }, [L("LMP-01", 8, 3200), L("CBL-01", 20, 650)]);
  act("sales_invoices", inv.i4, "post");
  inv.i5 = make("sales_invoices", { party_id: cust.ali, date: ago(0), due_date: ago(-14), warehouse_id: wh }, [L("CHR-01", 2, 18500)]);
  // Credit note drafted from a posted invoice (left as a draft for the tester to adjust and post).
  act("sales_invoices", inv.i1, "credit");
  const q = make("quotations", { party_id: cust.khi, date: ago(3), due_date: ago(-11) }, [L("MSE-01", 20, 1450), L("STD-01", 10, 2800)]);
  act("quotations", q, "send");
});

// --------------------------------------------------------- stock & POS outlet
step("pos", () => {
  const tr = make("stock_transfers", { date: ago(9), from_warehouse_id: wh, to_warehouse_id: outlet }, [
    { item_id: items["MSE-01"], qty: 15 }, { item_id: items["STD-01"], qty: 10 }, { item_id: items["CBL-01"], qty: 40 }, { item_id: items["LMP-01"], qty: 8 },
  ]);
  act("stock_transfers", tr, "post");
  const s1 = posCheckout(co, { warehouseId: outlet, method: "Cash", customer: "Walk-in", discount: 0, taxPercent: 18, lines: [{ itemId: items["MSE-01"], qty: 2, price: 1450 }, { itemId: items["CBL-01"], qty: 3, price: 650 }] });
  posCheckout(co, { warehouseId: outlet, method: "Card", customer: "Walk-in", discount: 100, taxPercent: 18, lines: [{ itemId: items["LMP-01"], qty: 1, price: 3200 }, { itemId: items["STD-01"], qty: 1, price: 2800 }] });
  posCheckout(co, { warehouseId: outlet, method: "Cash", customer: "Walk-in", discount: 0, taxPercent: 18, lines: [{ itemId: items["CBL-01"], qty: 5, price: 650 }] });
  act("pos_sales", s1.id, "refund"); // draft refund for the tester to post
  const adj = make("stock_adjustments", { date: ago(5), warehouse_id: wh, reason: "Damaged in storage" }, [{ item_id: items["CBL-01"], qty: -3 }]);
  act("stock_adjustments", adj, "post");
});

// ---------------------------------------------------------------- HR & payroll
step("hr", () => {
  const shift = make("shifts", { name: "Day shift", start_time: "09:00", end_time: "18:00", grace_minutes: 15 });
  const staff: [string, string, string, string, number, number, number][] = [
    ["E-001", "Ahmed Raza", "Sales Manager", "Sales", 90000, 10000, 5],
    ["E-002", "Sana Malik", "Accountant", "Finance", 70000, 5000, 3],
    ["E-003", "Bilal Khan", "Store Keeper", "Warehouse", 45000, 3000, 0],
    ["E-004", "Ayesha Noor", "Cashier", "Retail", 40000, 2500, 0],
    ["E-005", "Usman Tariq", "Sales Executive", "Sales", 55000, 4000, 0],
  ];
  const ids = staff.map(([code, name, designation, department, basic, allowances, tax]) =>
    make("employees", { code, name, designation, department, basic_salary: basic, allowances, tax_percent: tax, status: "Active", join_date: "2025-03-01", shift_id: shift }));
  const prev = month(1);
  make("attendance", { employee_id: ids[2], date: `${prev}-10`, status: "Absent" });
  make("attendance", { employee_id: ids[2], date: `${prev}-11`, status: "Absent" });
  make("attendance", { employee_id: ids[3], date: `${prev}-12`, status: "Late", check_in: "09:40", check_out: "18:00" });
  make("attendance", { employee_id: ids[0], date: ago(1), status: "Present", check_in: "08:55", check_out: "18:05" });
  const pr = make("payroll_runs", { period: prev });
  act("payroll_runs", pr, "generate");
  act("payroll_runs", pr, "post");
  act("payroll_runs", pr, "pay");
  make("leave_requests", { employee_id: ids[1], type: "Annual", from_date: ago(-5), to_date: ago(-6), days: 2, reason: "Family event" });
});

// --------------------------------------------------------------------- CRM
step("crm", () => {
  const leads = [
    ["Hamza Sheikh", "Sheikh Traders", "WhatsApp", "New", 250000], ["Farah Iqbal", "Iqbal Furniture", "Referral", "Contacted", 600000],
    ["Tariq Mehmood", "TM Electronics", "Facebook", "Qualified", 900000], ["Nadia Aslam", "Aslam Stationers", "Exhibition", "Won", 150000], ["Kamran Butt", "Butt Brothers", "Cold call", "Lost", 80000],
  ] as const;
  const ids = leads.map(([name, company, source, status, value]) => make("leads", { name, company, source, status, expected_value: value, phone: "0321-5550101", owner: "Ahmed Raza" }));
  make("activities", { type: "Call", subject: "Quote follow-up", lead_id: ids[1], date: ago(1), done: 1 });
  make("activities", { type: "Meeting", subject: "Showroom visit", customer_id: cust.khi, date: ago(-2) });
  make("activities", { type: "Task", subject: "Send price list on WhatsApp", lead_id: ids[0], date: ago(0) });
  make("campaigns", { name: "Winter Office Sale", channel: "WhatsApp", start_date: ago(10), end_date: ago(-20), budget: 50000, spent: 18000, leads_generated: 12, status: "Active" });
  make("campaigns", { name: "Trade Expo Stall", channel: "Events", start_date: ago(-30), budget: 120000, status: "Planned" });
});

// ---------------------------------------------------------------- projects
step("projects", () => {
  const emp = all<Row>(`SELECT id FROM employees WHERE company_id=? ORDER BY id`, co).map((e) => e.id as number);
  const p = make("projects", { name: "Office Fit-out for Karachi Electronics", customer_id: cust.khi, start_date: ago(20), end_date: ago(-40), budget: 450000, status: "Active" });
  make("tasks", { project_id: p, title: "Site survey and layout", employee_id: emp[0], start_date: ago(20), due_date: ago(12), progress: 100, status: "Done" });
  make("tasks", { project_id: p, title: "Furniture delivery", employee_id: emp[2], start_date: ago(8), due_date: ago(-4), progress: 60, status: "In Progress" });
  make("tasks", { project_id: p, title: "Installation and handover", employee_id: emp[4], due_date: ago(-30), progress: 0, status: "To Do" });
  make("time_entries", { project_id: p, employee_id: emp[0], date: ago(18), hours: 6, hourly_rate: 800, description: "Measurements" });
  make("time_entries", { project_id: p, employee_id: emp[4], date: ago(4), hours: 8, hourly_rate: 500, description: "Delivery coordination" });
  make("project_expenses", { project_id: p, date: ago(7), description: "Transport hire", amount: 18000 });
  make("boq_items", { project_id: p, item_no: "1", description: "Office chairs", unit: "Nos", qty: 20, rate: 18500 });
  make("boq_items", { project_id: p, item_no: "2", description: "Desk lamps", unit: "Nos", qty: 20, rate: 3200 });
});

// ------------------------------------------------------------------- assets
step("assets", () => {
  for (const [name, category, cost, life, funding] of [["Delivery Van (Suzuki Bolan)", "Vehicles", 3500000, 8, "Bank"], ["Office Laptops (5)", "IT equipment", 480000, 3, "Cash"], ["Showroom Shelving", "Furniture", 220000, 5, "Payable"]] as const) {
    const id = make("assets", { name, category, purchase_date: ago(30), cost, salvage_value: cost * 0.1, life_years: life, funding, location: "Lahore" });
    postAssetAcquisition(co, id);
  }
  runListAction(co, "assets", "depreciate_all");
});

// ---------------------------------------------------------- accounting extras
step("accounting", () => {
  act("journal_entries", make("journal_entries", { date: ago(12), memo: "Office rent" }, [
    { account_id: acc("6200"), debit: 60000, credit: 0, memo: "Rent" }, { account_id: acc("1010"), debit: 0, credit: 60000, memo: "Rent paid by cheque" },
  ]), "post");
  make("journal_entries", { date: ago(1), memo: "Bank charges (not yet posted)" }, [
    { account_id: acc("6200"), debit: 850, credit: 0, memo: "Bank charges" }, { account_id: acc("1010"), debit: 0, credit: 850, memo: "Bank charges" },
  ]);
  make("budgets", { period: month(0), account_id: acc("6200"), amount: 120000, note: "General expenses" });
  make("budgets", { period: month(0), account_id: acc("4000"), amount: 1500000, note: "Sales target" });
  make("bank_reconciliations", { account_id: acc("1010"), statement_date: ago(0), statement_balance: 4300000 });
});

// --------------------------------------------------------- demo user accounts
step("users", () => {
  const perms = (p: Record<string, string>) => JSON.stringify(Object.fromEntries(PERM_MODULES.map((m) => [m.key, p[m.key] ?? "none"])));
  const add = (email: string, name: string, p: Record<string, string>) =>
    run(`INSERT INTO users (company_id,name,email,password_hash,role,permissions,active) VALUES (?,?,?,?,'user',?,1)`, co, name, email, hashPassword(password), perms(p));
  add("sales@demo.test", "Sara (Salesperson)", { crm: "edit", sales: "edit", inventory: "view" });
  add("cashier@demo.test", "Zain (Cashier)", { pos: "edit", inventory: "view" });
  add("accountant@demo.test", "Hina (Accountant)", { accounting: "full", sales: "full", procurement: "full", assets: "full", inventory: "view", hr: "view", pos: "view" });
});

// ------------------------------------------------------------------- summary
const count = (t: string) => (get<Row>(`SELECT COUNT(*) c FROM "${t}" WHERE company_id=?`, co)?.c as number) ?? 0;
const tb = get<Row>(`SELECT ROUND(SUM(l.debit),2) d, ROUND(SUM(l.credit),2) c FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id WHERE j.company_id=? AND j.status='Posted'`, co)!;
const lines = [
  "DEMO LOGINS (all use the same password)",
  `Password:     ${password}`,
  "Administrator: admin@demo.test       (everything, including Settings and Audit log)",
  "Salesperson:   sales@demo.test       (Sales, CRM; cannot post or approve)",
  "Cashier:       cashier@demo.test     (POS only)",
  "Accountant:    accountant@demo.test  (accounts, sales, purchases, assets)",
];
fs.mkdirSync(path.join(process.cwd(), "tmp", "demo-share"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "tmp", "demo-share", "credentials.txt"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`\nCreated: ${count("items")} items, ${count("customers")} customers, ${count("vendors")} vendors, ${count("sales_invoices")} invoices, ${count("purchase_bills")} bills, ${count("pos_sales")} POS sales, ${count("employees")} employees.`);
console.log(`Ledger check: total debits ${tb.d} = total credits ${tb.c} -> ${tb.d === tb.c ? "balanced" : "NOT BALANCED"}`);
