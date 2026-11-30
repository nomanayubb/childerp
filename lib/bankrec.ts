// Bank reconciliation: ledger lines on a bank/cash account are ticked as "cleared" when they
// appear on the bank statement. journal_entries_lines.reconciled_id holds the reconciliation
// that cleared them; amounts are debit − credit (money in is positive).
import { all, get, run, tx } from "./db";

type Row = Record<string, unknown>;
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface BankLine { id: number; date: string; number: string; memo: string; amount: number; ticked: boolean }

function recOf(companyId: number, recId: number) {
  return get<{ id: number; account_id: number; statement_date: string; statement_balance: number; status: string }>(
    `SELECT id, account_id, statement_date, statement_balance, status FROM bank_reconciliations WHERE id=? AND company_id=?`, recId, companyId,
  );
}

/** Lines that may be ticked on this reconciliation: posted, on its account, up to the statement date, not cleared elsewhere. */
export function bankLines(companyId: number, recId: number): BankLine[] {
  const rec = recOf(companyId, recId);
  if (!rec) return [];
  return all<Row>(
    `SELECT l.id, j.date, j.number, COALESCE(NULLIF(l.memo,''), j.memo, '') memo, l.debit, l.credit, l.reconciled_id
       FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
      WHERE j.company_id=? AND j.status='Posted' AND l.account_id=? AND j.date<=? AND (l.reconciled_id IS NULL OR l.reconciled_id=?)
      ORDER BY j.date, j.id, l.id`,
    companyId, rec.account_id, rec.statement_date, rec.id,
  ).map((l) => ({
    id: Number(l.id), date: String(l.date), number: String(l.number), memo: String(l.memo ?? ""),
    amount: r2(n(l.debit) - n(l.credit)), ticked: l.reconciled_id === rec.id,
  }));
}

/** Balance of everything cleared on earlier, completed reconciliations of the account. */
function openingBalance(companyId: number, accountId: number, recId: number): number {
  return r2(n(get<Row>(
    `SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_entries_lines l
       JOIN bank_reconciliations b ON b.id=l.reconciled_id
      WHERE b.company_id=? AND b.account_id=? AND b.status='Completed' AND b.id<>?`,
    companyId, accountId, recId,
  )?.v));
}

/** Drops ticks that no longer fit (account or date changed) and stores opening, cleared balance and difference. */
export function refreshBankRec(companyId: number, recId: number) {
  const rec = recOf(companyId, recId);
  if (!rec) return;
  run(
    `UPDATE journal_entries_lines SET reconciled_id=NULL WHERE reconciled_id=? AND (account_id<>? OR doc_id IN
       (SELECT id FROM journal_entries WHERE company_id=? AND (date>? OR status<>'Posted')))`,
    rec.id, rec.account_id, companyId, rec.statement_date,
  );
  const opening = openingBalance(companyId, rec.account_id, rec.id);
  const ticked = r2(n(get<Row>(`SELECT COALESCE(SUM(debit - credit),0) v FROM journal_entries_lines WHERE reconciled_id=?`, rec.id)?.v));
  const cleared = r2(opening + ticked);
  run(
    `UPDATE bank_reconciliations SET opening_balance=?, cleared_balance=?, difference=? WHERE id=? AND company_id=?`,
    opening, cleared, r2(n(rec.statement_balance) - cleared), rec.id, companyId,
  );
}

/** Replaces this draft reconciliation's ticks with the given ledger lines (only eligible ones are accepted). */
export function setTicks(companyId: number, recId: number, lineIds: number[]) {
  tx(() => {
    const rec = recOf(companyId, recId);
    if (!rec) throw new Error("Reconciliation not found.");
    if (rec.status !== "Draft") throw new Error("This reconciliation is completed. Reopen it to change the ticks.");
    const allowed = new Set(bankLines(companyId, recId).map((l) => l.id));
    run(`UPDATE journal_entries_lines SET reconciled_id=NULL WHERE reconciled_id=?`, rec.id);
    for (const id of lineIds) if (allowed.has(id)) run(`UPDATE journal_entries_lines SET reconciled_id=? WHERE id=?`, rec.id, id);
    refreshBankRec(companyId, recId);
  });
}

/** Undo all ticks of a reconciliation (used when a draft is deleted). */
export function clearTicks(recId: number) {
  run(`UPDATE journal_entries_lines SET reconciled_id=NULL WHERE reconciled_id=?`, recId);
}

/**
 * The classic reconciliation statement at the statement date:
 * balance per books − deposits not yet on the statement + payments not yet on the statement = balance per bank.
 */
export function reconciliationStatement(companyId: number, recId: number) {
  const rec = recOf(companyId, recId);
  if (!rec) return null;
  const book = r2(n(get<Row>(
    `SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_entries_lines l JOIN journal_entries j ON j.id=l.doc_id
      WHERE j.company_id=? AND j.status='Posted' AND l.account_id=? AND j.date<=?`,
    companyId, rec.account_id, rec.statement_date,
  )?.v));
  const open = bankLines(companyId, recId).filter((l) => !l.ticked);
  const inTransit = r2(open.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0));
  const unpresented = r2(-open.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0));
  const perBank = r2(book - inTransit + unpresented);
  return { book, inTransit, unpresented, perBank, statement: r2(n(rec.statement_balance)), difference: r2(n(rec.statement_balance) - perBank) };
}
