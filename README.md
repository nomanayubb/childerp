# Child ERP

All-in-one cloud ERP: Sales, Procurement, Inventory & Warehouse, Manufacturing,
Financial Management, HRM & Payroll, CRM, Projects, Assets, POS and Reports.

Everything lives in this folder, including the database (`data/erp.db`).

## Run it

```powershell
npm install        # first time only
npm run dev        # development: http://localhost:9500
```

Production: `npm run build` then `npm start`.

**Putting it online:** see [DEPLOY.md](DEPLOY.md). One server runs the app, daily backups and
automatic HTTPS (`docker compose up -d --build`). Set `SIGNUP_CODE` so only your customers can
create companies, and `FBR_ENC_KEY` to protect their FBR tokens. Sign-in is limited to 5 wrong
passwords per account (30 per connection) per 15 minutes. `GET /api/health` reports status.

Open the app and choose **Create an account** to set up your first company. A
default chart of accounts and a "Main Warehouse" are created for you.

## How the modules work together

| Action | Stock | Ledger |
| --- | --- | --- |
| Post purchase bill | Stock in, average cost updated | Dr Inventory / Dr Tax, Cr Payables |
| Post sales invoice | Stock out (blocked if insufficient) | Dr Receivables, Cr Sales + Tax, Dr COGS, Cr Inventory |
| Receipt / vendor payment | - | Dr Cash/Bank, Cr Receivables (or reverse for payables) |
| Credit note (sales return) | Returned goods back in at their original cost (optional) | Dr Sales Returns + Tax, Cr Receivables (any excess refunded from Cash/Bank), Dr Inventory, Cr COGS |
| Purchase return (debit note) | Goods out at the bill cost (optional) | Dr Payables (any excess refunded into Cash/Bank), Cr Inventory / COGS / Expenses, Cr Tax |
| Cancel invoice / bill, reverse receipt / payment / manual journal | Stock movements undone | Opposite journal entry posted; the original is marked "Reversed by" |
| Stock transfer / adjustment | Moves or corrects stock | Adjustments hit Inventory |
| Production order complete | Components out, finished goods in | Materials + labor + overhead capitalised, job cost recorded |
| POS sale | Stock out of the outlet | Cash/Bank, Sales, Tax, COGS |
| Payroll (generate / post / pay) | - | Salaries expense, payable, deductions |
| Asset register / depreciation / disposal / revaluation | - | Fixed Assets, Accumulated Depreciation, gain/loss |

Reports (Profit & Loss, Balance Sheet, Trial Balance, General Ledger, Cash Flow,
Budget vs Actual, Inventory, Sales, Purchases, Receivables/Payables Aging,
Outlet Comparison, Sales Tax Return) are all computed from posted ledger and stock data.

**Sales Tax Return** (Reports, or Financial Management → Sales tax return; opens on the current
month): a summary (output sales tax + further + extra tax − tax withheld by customers − input tax =
net payable or carry forward, plus FED payable), a sales register (invoices, debit notes, credit
notes, POS by day, with buyer NTN, registration, FBR number and every tax) and a purchase register
(bills and purchase returns with vendor NTN). It checks itself against the Sales Tax (2100) and
FED (2110) ledger accounts. These are working papers to help you file on IRIS; input tax is listed
as recorded and admissibility is not checked.

**IRIS import files** (on the Sales Tax Return page): CSV rows in the exact column order of FBR's
own *Sales Invoice Template* (v1.0.44, Annex-C: invoices, debit notes, credit notes) and *Purchase
Invoice Template* (v1.0.29, Annex-A: bills, purchase returns as supplier credit notes), one row
per line, with FBR's spellings for sale types, provinces, document types and reasons. Steps:
download the templates from https://e.fbr.gov.pk/SOP/IRIS/help/index.html, paste the CSV rows at
A7, fill in registration no. and tax period, press the template's **Validate** button (it stamps
the control code IRIS checks), then import in IRIS → Invoice Management → Sales Ledger. The page
lists anything IRIS would reject first (missing HS code, NTN, province, "standard rate" items
at 0% tax...). Not included: POS sales and FED in excise mode. Invoices already sent through
digital invoicing are normally in IRIS already; import only what is missing. Vendors now have
province and registration fields for the purchase file.

FBR spellings: item sale types now use FBR's exact text ("Goods at standard rate (default)",
"Exempt goods"); older values are converted automatically. Debit note reasons use FBR's list.

## Returns, credit notes and corrections

- **Customer returns or price reductions:** open the posted invoice → **Create credit note**. It is
  pre-filled with what can still be returned; change the quantities or rates, choose whether the goods
  come back into stock, then **Post credit note**. It cannot exceed the invoice, or return more than was sold.
  If the customer had already paid, the excess is refunded from the account you choose.
- **Returns to a vendor:** open the posted bill → **Create purchase return** (debit note). Same rules.
- **Mistakes:** an invoice or bill with no payments or returns can be **cancelled** (stock and ledger
  are reversed; it is kept, marked Cancelled). A posted receipt or vendor payment can be **reversed**
  (e.g. a bounced cheque). A manual journal entry can be **reversed**. Credit notes and purchase returns
  can be cancelled. Nothing posted is ever deleted; every correction leaves an opposite entry.
- An invoice accepted by FBR cannot be cancelled; issue a credit note instead.
- **POS refunds:** open the POS sale (POS → Retail Billing, or **↩ Refund a sale** on the terminal) →
  **Refund / return items**. Set the quantities, whether the goods go back into stock, and how the money
  is paid back (Cash / Card / Bank), then **Post refund**. The original discount and tax rate are applied
  pro rata automatically; refunds cannot exceed what was sold. Users with *Create & edit* POS access can
  prepare a refund, but only *Full* POS access can post it. Refunds can be cancelled.
- Returns, credit notes and refunds always take their share of the original discount automatically.

## Bank reconciliation

**Financial Management → Bank Reconciliation → New**: choose the bank (or cash) account, the
statement date and the closing balance on the bank statement. The page lists every posted
receipt and payment on that account up to that date that is not yet reconciled; tick the ones
on the statement (Tick all / Untick all help), **Save ticks**, and watch the difference.
Missing bank charges, profit or direct debits: post a manual journal to the account, then tick
it. **Complete reconciliation** only works when the difference is 0. The page also shows the
reconciliation statement (balance per books − deposits not yet on the statement + unpresented
cheques = balance per bank). Cleared items are remembered, so next month starts from the last
reconciled balance with only the open items. Rules: one open reconciliation per account; dates
must move forward; only the latest one can be reopened; deleting a draft releases its ticks.
Not yet: importing a bank statement file to tick items automatically.

## Users and permissions

**Settings → Users and permissions** (administrators only):
- **Administrator**: everything, including Settings, users and FBR. There must always be at least one.
- **User**: choose an access level per module:
  - *No access*: the module is hidden.
  - *View only*: lists, records, print and that module's reports.
  - *Create & edit*: also new records and drafts, and steps such as confirming an order or creating a draft invoice.
    Cannot post, approve, cancel, reverse or delete.
  - *Full*: also post, approve, cancel, reverse and delete.
- Quick presets: Salesperson, Cashier (POS), Accountant, Store keeper, HR officer, View everything.
- Reports follow module access (Financial Management → P&L, Balance Sheet etc.; Sales → Sales report
  and receivables; Procurement → purchases and payables; Inventory → stock; POS → outlets).
- Records shared by several modules (e.g. Items under Sales) give at most *Create & edit* through
  the other module; full control needs access to the owning module.
- Untick **Can sign in** to disable someone (they are signed out at once). Resetting a password also
  signs them out. Checks are enforced on the server, not just by hiding buttons.

## Audit log

**Audit log** in the menu (administrators only) lists who did what and when, newest first:
records created, edited (with old → new values) and deleted; every button such as Post, Approve,
Cancel, Reverse and Refund; POS sales; FBR checks and submissions; company, FBR and user changes;
sign-ins, failed sign-ins and sign-outs; and attempts blocked for lack of permission. Filter by
user, type of event, record type, dates or text. Each record also has a **History** section.

Entries cannot be edited or deleted from the app. Passwords and the FBR token are never written
to the log ("New token saved" / "Password reset" only). Times are in the server's local time.

## FBR digital invoicing (PRAL)

Implements "Technical Specification for DI API v1.12" (copy in `docs/fbr/`).

Setup, in order:
1. **Settings → Company profile**: company name, NTN (7 digits) or CNIC (13), and address.
2. **Settings → FBR digital invoicing**: province, paste the token FBR issues you, keep
   **Sandbox**, then press **Test connection**. The token is encrypted in the database.
3. **Items**: every item sold needs an HS code (0000.0000), FBR unit of measure and sales
   tax %. **Customers**: NTN/CNIC, province, address and registered/unregistered.
4. Open a sales invoice. The **FBR digital invoicing** panel lists anything missing, then
   **Check with FBR** (validates only) and **Submit to FBR**.
5. After FBR accepts, the invoice gets its FBR invoice number, is locked, and prints with
   the number and a QR code (version 2, 1 x 1 inch).

**Debit notes** (charging a customer more on an invoice, e.g. undercharged price): open the posted
invoice → **Create debit note**, enter the extra amount per unit (remove lines that do not change),
choose a reason, post it, then **Submit to FBR**. It is sent as invoice type "Debit Note" with the
original invoice's FBR number. Before sending, the app checks FBR's documented rules: the original
invoice must already be accepted by FBR; the debit note must be dated on/after it and within 180
days; its sales tax may not exceed the original invoice's; a reason is required (remarks too for
"Others"). The customer then owes the extra amount on that invoice. An accepted debit note is
locked and prints with its FBR number and QR code. **Unconfirmed:** the spec requires a reason but
does not name the JSON field; we send `reason` and `reasonRemarks`. Confirm in the sandbox.

**Further tax, FED and extra tax** (quotations, sales orders, invoices, credit and debit notes):
- *Further tax*: set the rate under **Settings → Company profile** (0 = off). It is added
  automatically to taxable lines when the customer's registration is **Unregistered**; tick
  *Exempt from further tax* on items it does not apply to. Posted to Sales Tax (Payable).
- *FED* and *extra tax*: set a % on the item; it is filled in on sale lines (editable per line).
  FED is posted to **2110 FED Payable**; extra tax to Sales Tax (Payable).
- Sent to FBR per item as `furtherTax`, `fedPayable` and `extraTax`; `salesTaxApplicable` is the
  sales tax only and `totalValues` includes every tax. All are charged on the discounted value.
  Confirm in the sandbox, especially for FED "in sales tax mode" goods, which the spec describes
  only briefly. POS sales do not add further tax or FED yet.

**Sales tax withheld at source**: for customers who are withholding agents, set *Sales tax withheld by
this customer (% of sales tax)* on the customer (e.g. 20 for one-fifth, 100 for all). Their invoices,
debit and credit notes then show the withheld amount and **Customer pays** (total minus withheld).
Only that net amount is charged to Receivables, and Sales Tax (Payable) is reduced by the withheld
part, because the customer pays it to FBR. Each line reports it to FBR as `salesTaxWithheldAtSource`.
It applies to sales tax only (not further tax, FED or extra tax). Keep the withholding certificates
the customer gives you; matching them to the log is not automated yet.

Tax is now set **per line** (defaults from the item), as FBR requires. Every call is
logged on the invoice. Put FBR's official logo at `public/fbr-logo.png` to print it.

Local test without credentials: `node scripts/dev-with-mock.mjs` runs the app on port 3100
against a mock gateway (token `MOCK-TOKEN-1234567890`), using a separate database
(`data/test.db`) so your real data is untouched. Testing only.

Unconfirmed details to verify in the sandbox: whether `valueSalesExcludingST` is before or after discount (we
send it after, with the discount shown separately), and exact province spellings (Test
connection prints FBR's list). The spec does not say what the QR encodes; we encode the
FBR invoice number.

## Where things are

- `lib/schema.ts` - every module's fields, statuses and buttons, defined once.
  Adding a field here adds the column, form input and list column.
- `lib/posting.ts` - business rules that connect the modules.
- `lib/crud.ts`, `lib/db.ts`, `lib/auth.ts`, `lib/actions.ts` - data access, SQLite, login, server actions.
- `lib/reports.ts` - report queries.
- `app/` - screens. `components/` - shared UI (forms, POS terminal, sidebar).

## Known limits (honest list)

- **FBR digital invoicing** is built to the official spec but has **not been run
  against the real FBR gateway** (that needs your tax registration and token). It was
  tested against a local mock that follows the spec. Run FBR's sandbox scenarios first.
  Not supported yet: sending credit notes to FBR, 3rd-schedule retail-price items, and sale types beyond standard, reduced,
  exempt and zero-rated. Credit notes are recorded in the books only; report them to FBR as
  FBR requires (the spec limits credit notes to specific users).
- **ZATCA** (Saudi Arabia) is not built.
- Not reversible yet from the app: stock transfers and adjustments, production orders,
  payroll runs and asset entries. Use a manual journal for now.
- Dates ("today") use the server's local time zone; run the server in Pakistan time.
- Money is stored as decimal numbers rounded to 2 places (fine for an MVP; consider
  integer minor units before heavy production use).
- SQLite (built into Node) is a single-server database. For many concurrent
  customers, move to PostgreSQL; `lib/db.ts` is the only file that touches it.
- Permissions are per module, not per warehouse/outlet or per record (a cashier can sell from
  any outlet).
- The audit log records actions taken in the app; someone with direct access to the database
  file could still change it. Keep the server and `data/` folder secured and backed up.
- No automated tests yet; the main flows were checked by hand in the browser.
