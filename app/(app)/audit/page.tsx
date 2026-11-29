import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession, listUsers } from "@/lib/auth";
import { ENTITIES, entityMap } from "@/lib/schema";
import { AUDIT_KINDS, listAudit } from "@/lib/audit";
import { first } from "@/components/Flash";

type SP = Record<string, string | string[] | undefined>;
const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const kindLabel = Object.fromEntries(AUDIT_KINDS.map((k) => [k.key, k.label]));
const tone: Record<string, string> = {
  delete: "!bg-red-100 !text-red-700", denied: "!bg-red-100 !text-red-700", login_failed: "!bg-amber-100 !text-amber-800",
  action: "!bg-teal-100 !text-teal-800", user: "!bg-indigo-100 !text-indigo-800", settings: "!bg-indigo-100 !text-indigo-800",
};

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requireSession();
  if (s.role !== "admin") redirect(`/?error=${encodeURIComponent("Only administrators can see the audit log.")}`);
  const sp = await searchParams;
  const filter = {
    user: Number(first(sp.user)) || undefined,
    kind: AUDIT_KINDS.some((k) => k.key === first(sp.kind)) ? first(sp.kind) : undefined,
    entity: entityMap[first(sp.entity) ?? ""] || first(sp.entity) === "users" ? first(sp.entity) : undefined,
    from: isDate(first(sp.from)) ? first(sp.from) : undefined,
    to: isDate(first(sp.to)) ? first(sp.to) : undefined,
    q: first(sp.q) ?? undefined,
    page: Math.max(1, Number(first(sp.page)) || 1),
  };
  const { rows, total, page, pages } = listAudit(s.companyId, filter);
  const users = listUsers(s.companyId);
  const qs = (p: number) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filter, page: p })) if (v != null && v !== "") u.set(k, String(v));
    return `?${u}`;
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Audit log</h1>
        <p className="text-sm text-slate-500">Every change, posting, sign-in and blocked attempt, newest first. Entries cannot be edited or deleted.</p>
      </div>

      <form className="card grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6">
        <div><label className="label" htmlFor="a_user">User</label>
          <select id="a_user" name="user" defaultValue={filter.user ?? ""} className="input">
            <option value="">Everyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></div>
        <div><label className="label" htmlFor="a_kind">What happened</label>
          <select id="a_kind" name="kind" defaultValue={filter.kind ?? ""} className="input">
            <option value="">Anything</option>
            {AUDIT_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select></div>
        <div><label className="label" htmlFor="a_entity">Record type</label>
          <select id="a_entity" name="entity" defaultValue={filter.entity ?? ""} className="input">
            <option value="">All</option>
            <option value="users">Users</option>
            {ENTITIES.map((e) => <option key={e.key} value={e.key}>{e.plural}</option>)}
          </select></div>
        <div><label className="label" htmlFor="a_from">From</label><input id="a_from" type="date" name="from" defaultValue={filter.from} className="input" /></div>
        <div><label className="label" htmlFor="a_to">To</label><input id="a_to" type="date" name="to" defaultValue={filter.to} className="input" /></div>
        <div><label className="label" htmlFor="a_q">Search</label><input id="a_q" name="q" defaultValue={filter.q} placeholder="e.g. INV-00012" className="input" /></div>
        <div className="flex gap-2 sm:col-span-3 lg:col-span-6">
          <button className="btn btn-primary">Filter</button>
          <Link href="/audit" className="btn">Clear</Link>
          <span className="ml-auto self-center text-sm text-slate-500">{total} entr{total === 1 ? "y" : "ies"}</span>
        </div>
      </form>

      <div className="card overflow-x-auto">
        <table className="tbl min-w-[800px]">
          <thead><tr><th>When</th><th>User</th><th>What</th><th>Record</th><th>Details</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-slate-500">Nothing recorded for these filters.</td></tr>}
            {rows.map((r) => {
              const e = r.entity ? entityMap[r.entity] : null;
              const link = e && r.record_id && r.kind !== "delete" ? `/e/${e.key}/${r.record_id}` : null;
              return (
                <tr key={r.id} className="align-top">
                  <td className="whitespace-nowrap tabular-nums">{r.at}</td>
                  <td className="whitespace-nowrap">{r.user_name ?? "—"}</td>
                  <td><span className={`badge ${tone[r.kind] ?? ""}`}>{kindLabel[r.kind] ?? r.kind}</span><div className="mt-1 text-sm">{r.summary}</div></td>
                  <td className="whitespace-nowrap">
                    {e && <div className="text-xs text-slate-500">{e.label}</div>}
                    {link ? <Link className="text-teal-700 hover:underline" href={link}>{r.record_label || `#${r.record_id}`}</Link> : (r.record_label ?? "")}
                  </td>
                  <td className="max-w-md whitespace-pre-wrap break-words text-sm text-slate-700">{r.details}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>Page {page} of {pages}</span>
          <div className="flex gap-2">
            {page > 1 && <Link className="btn" href={qs(page - 1)}>← Newer</Link>}
            {page < pages && <Link className="btn" href={qs(page + 1)}>Older →</Link>}
          </div>
        </div>
      )}
    </div>
  );
}
