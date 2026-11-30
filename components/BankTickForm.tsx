"use client";

import { useMemo, useState } from "react";
import { saveBankTicks } from "@/lib/actions";

export interface TickLine { id: number; date: string; number: string; memo: string; amount: number; ticked: boolean }

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Tick the ledger lines that appear on the bank statement; the difference updates as you go. */
export default function BankTickForm({ recId, lines, opening, statement, editable }: {
  recId: number; lines: TickLine[]; opening: number; statement: number; editable: boolean;
}) {
  const [ticked, setTicked] = useState<Set<number>>(() => new Set(lines.filter((l) => l.ticked).map((l) => l.id)));
  const cleared = useMemo(() => Math.round((opening + lines.filter((l) => ticked.has(l.id)).reduce((s, l) => s + l.amount, 0)) * 100) / 100, [ticked, lines, opening]);
  const diff = Math.round((statement - cleared) * 100) / 100;
  const toggle = (id: number) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <form action={saveBankTicks} className="space-y-3">
      <input type="hidden" name="__id" value={recId} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div><div className="text-xs uppercase text-slate-500">Last reconciled</div><div className="font-semibold">{money(opening)}</div></div>
        <div><div className="text-xs uppercase text-slate-500">Cleared balance</div><div className="font-semibold">{money(cleared)}</div></div>
        <div><div className="text-xs uppercase text-slate-500">Bank statement</div><div className="font-semibold">{money(statement)}</div></div>
        <div>
          <div className="text-xs uppercase text-slate-500">Difference</div>
          <div className={`font-semibold ${Math.abs(diff) < 0.005 ? "text-teal-700" : "text-red-600"}`}>{money(diff)}{Math.abs(diff) < 0.005 ? " ✓" : ""}</div>
        </div>
      </div>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn !px-2 !py-1 text-xs" onClick={() => setTicked(new Set(lines.map((l) => l.id)))}>Tick all</button>
          <button type="button" className="btn !px-2 !py-1 text-xs" onClick={() => setTicked(new Set())}>Untick all</button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="tbl min-w-[640px]">
          <thead><tr><th className="w-10"><span className="sr-only">On statement</span>✓</th><th>Date</th><th>Entry</th><th>Description</th><th className="text-right">Money in</th><th className="text-right">Money out</th></tr></thead>
          <tbody>
            {lines.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-500">No unreconciled items on this account up to the statement date.</td></tr>}
            {lines.map((l) => (
              <tr key={l.id} className={ticked.has(l.id) ? "bg-teal-50" : ""}>
                <td>
                  <input type="checkbox" name="line" value={l.id} checked={ticked.has(l.id)} disabled={!editable}
                    onChange={() => toggle(l.id)} aria-label={`On statement: ${l.number} ${l.memo}`} className="h-4 w-4 accent-teal-700" />
                </td>
                <td className="whitespace-nowrap">{l.date}</td><td className="whitespace-nowrap">{l.number}</td><td>{l.memo}</td>
                <td className="text-right tabular-nums">{l.amount > 0 ? money(l.amount) : ""}</td>
                <td className="text-right tabular-nums">{l.amount < 0 ? money(-l.amount) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && <button className="btn btn-primary">Save ticks</button>}
    </form>
  );
}
