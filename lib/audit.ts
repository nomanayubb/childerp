// Audit trail: who did what, and when. Rows are only ever inserted, never changed.
import { all, get, run } from "./db";
import { entityMap, tableOf, type Entity, type Field } from "./schema";
import { localDateTime, plain } from "./format";

type Row = Record<string, any>;

export type AuditKind =
  | "create" | "update" | "delete" | "action" | "pos_sale" | "fbr"
  | "settings" | "user" | "login" | "login_failed" | "logout" | "denied";

export const AUDIT_KINDS: { key: AuditKind; label: string }[] = [
  { key: "create", label: "Created" },
  { key: "update", label: "Edited" },
  { key: "delete", label: "Deleted" },
  { key: "action", label: "Posted / approved / cancelled" },
  { key: "pos_sale", label: "POS sale" },
  { key: "fbr", label: "FBR submission" },
  { key: "settings", label: "Settings changed" },
  { key: "user", label: "Users and permissions" },
  { key: "login", label: "Signed in" },
  { key: "login_failed", label: "Failed sign-in" },
  { key: "logout", label: "Signed out" },
  { key: "denied", label: "Blocked (no permission)" },
];

export interface AuditEntry {
  companyId: number;
  user?: { userId: number; name: string } | null;
  kind: AuditKind;
  summary: string;
  entity?: string | null;
  recordId?: number | null;
  label?: string | null;
  details?: string | null;
}

/** Record an event. Never throws: a logging problem must not break the user's work. */
export function audit(a: AuditEntry) {
  try {
    run(
      `INSERT INTO audit_log (company_id, at, user_id, user_name, kind, summary, entity, record_id, record_label, details)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      a.companyId, localDateTime(), a.user?.userId ?? null, a.user?.name ?? null, a.kind, a.summary.slice(0, 300),
      a.entity ?? null, a.recordId ?? null, a.label?.slice(0, 200) ?? null, a.details ? a.details.slice(0, 4000) : null,
    );
  } catch (err) {
    console.error("Audit log write failed:", err);
  }
}

export const recordLabel = (row: Row | null | undefined): string =>
  row ? String(row.number ?? row.name ?? row.title ?? row.code ?? `#${row.id}`) : "";

function refLabel(companyId: number, ref: string, id: unknown, cache: Map<string, string>): string {
  const key = `${ref}:${id}`;
  if (!cache.has(key)) {
    const t = entityMap[ref];
    const r = t ? get<Row>(`SELECT (${t.labelSql ?? "id"}) AS label FROM "${tableOf(t)}" WHERE id=? AND company_id=?`, id, companyId) : null;
    cache.set(key, r?.label != null ? String(r.label) : `#${id}`);
  }
  return cache.get(key)!;
}

function show(f: Field, row: Row | null, companyId: number, cache: Map<string, string>): string {
  const v = row?.[f.name];
  if (v == null || v === "") return "—";
  if (f.type === "ref") return row?.[`${f.name}__label`] || refLabel(companyId, f.ref!, v, cache);
  if (f.type === "money") return plain(v);
  if (f.type === "bool") return Number(v) ? "Yes" : "No";
  return String(v);
}

function lineText(companyId: number, e: Entity, l: Row, cache: Map<string, string>): string {
  return (e.lines ?? [])
    .filter((f) => !f.readonly)
    .map((f) => {
      const v = l[f.name];
      if (v == null || v === "" || ((f.type === "number" || f.type === "money") && Number(v) === 0 && f.name !== "qty")) return "";
      const text = f.type === "ref" ? refLabel(companyId, f.ref!, v, cache) : f.type === "money" ? plain(v) : String(v);
      return f.name === "item_id" || f.name === "account_id" || f.name === "employee_id" ? text : `${f.label} ${text}`;
    })
    .filter(Boolean)
    .join(", ");
}

/** Human-readable list of what changed between two versions of a record. */
export function diffRecord(companyId: number, e: Entity, before: { row: Row; lines: Row[] }, after: { row: Row; lines: Row[] }): string {
  const cache = new Map<string, string>();
  const out: string[] = [];
  for (const f of e.fields) {
    if (f.hidden) continue;
    const a = show(f, before.row, companyId, cache);
    const b = show(f, after.row, companyId, cache);
    if (a !== b) out.push(`${f.label}: ${a} → ${b}`);
  }
  if (e.lines) {
    const was = before.lines.map((l) => lineText(companyId, e, l, cache));
    const now = after.lines.map((l) => lineText(companyId, e, l, cache));
    const left = [...now];
    const removed: string[] = [];
    for (const w of was) {
      const i = left.indexOf(w);
      if (i >= 0) left.splice(i, 1); else removed.push(w);
    }
    for (const r of removed.slice(0, 10)) out.push(`Line removed: ${r}`);
    for (const a of left.slice(0, 10)) out.push(`Line added: ${a}`);
  }
  return out.length ? out.join("\n") : "No changes";
}

/** Short description of a newly created record (its main fields). */
export function describeRecord(companyId: number, e: Entity, doc: { row: Row; lines: Row[] }): string {
  const cache = new Map<string, string>();
  const parts = e.fields
    .filter((f) => !f.hidden && (f.list || f.required) && f.name !== "status")
    .map((f) => `${f.label}: ${show(f, doc.row, companyId, cache)}`);
  if (e.lines && doc.lines.length) parts.push(`${doc.lines.length} line(s)`);
  return parts.join("\n");
}

export interface AuditFilter { user?: number; kind?: string; entity?: string; from?: string; to?: string; q?: string; page?: number }

export function listAudit(companyId: number, f: AuditFilter, pageSize = 100) {
  const where = ["company_id=?"];
  const params: unknown[] = [companyId];
  if (f.user) { where.push("user_id=?"); params.push(f.user); }
  if (f.kind) { where.push("kind=?"); params.push(f.kind); }
  if (f.entity) { where.push("entity=?"); params.push(f.entity); }
  if (f.from) { where.push("at >= ?"); params.push(f.from); }
  if (f.to) { where.push("at <= ?"); params.push(`${f.to} 23:59:59`); }
  if (f.q?.trim()) {
    where.push("(summary LIKE ? OR record_label LIKE ? OR details LIKE ? OR user_name LIKE ?)");
    const like = `%${f.q.trim()}%`;
    params.push(like, like, like, like);
  }
  const page = Math.max(1, f.page ?? 1);
  const total = get<{ c: number }>(`SELECT COUNT(*) c FROM audit_log WHERE ${where.join(" AND ")}`, ...params)!.c;
  const rows = all<Row>(
    `SELECT * FROM audit_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export const recordHistory = (companyId: number, entity: string, recordId: number) =>
  all<Row>(`SELECT * FROM audit_log WHERE company_id=? AND entity=? AND record_id=? ORDER BY id DESC LIMIT 50`, companyId, entity, recordId);
