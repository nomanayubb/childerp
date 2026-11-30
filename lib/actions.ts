"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createHash, timingSafeEqual } from "node:crypto";
import { blockedFor, clearLimit, clientIp, hit } from "./ratelimit";
import {
  AccessDenied, assertEntity, assertModule, createCompanyWithAdmin, endSession, getSession, hashPassword, requireAdmin, requireSession,
  startSession, verifyPassword, type Session,
} from "./auth";
import { get, run, tx } from "./db";
import { deleteRow, entityOrThrow, getRow, saveRow } from "./crud";
import { audit, describeRecord, diffRecord, recordLabel } from "./audit";
import { setTicks } from "./bankrec";
import { callFbr, isFbrDoc, testConnection, type FbrDoc } from "./fbr";
import { encryptSecret } from "./secret";
import { FBR_PROVINCES, FBR_SCENARIOS, entityMap } from "./schema";
import { LEVELS, PERM_MODULES, actionNeeds, parsePerms, type Level, type Perms } from "./permissions";
import { posCheckout, postAssetAcquisition, runAction, runListAction, type PosLine } from "./posting";

export interface FormState { error?: string; message?: string; values?: Record<string, string> }

const msgOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** Constant-time comparison (for the sign-up code). */
function sameText(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}
const enc = encodeURIComponent;
const who = (s: Session) => ({ userId: s.userId, name: s.name });

/** Log a permission refusal (someone tried something their access does not allow). */
function auditDenied(s: Session, err: unknown, entity?: string | null, recordId?: number | null) {
  if (err instanceof AccessDenied) {
    audit({ companyId: s.companyId, user: who(s), kind: "denied", summary: "Blocked: no permission", entity, recordId, details: err.message });
  }
}

// ---------------------------------------------------------------- auth
const FIFTEEN_MIN = 15 * 60_000;
const ONE_HOUR = 60 * 60_000;

export async function login(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  // Password-guessing protection: 5 wrong tries per account and 30 per IP address in 15 minutes.
  const ip = await clientIp();
  const wait = Math.max(blockedFor(`login:email:${email}`, 5, FIFTEEN_MIN), blockedFor(`login:ip:${ip}`, 30, FIFTEEN_MIN));
  if (wait) return { error: `Too many wrong attempts. Try again in ${wait} minute${wait === 1 ? "" : "s"}.`, values: { email } };
  const u = get<any>(`SELECT id, company_id, name, password_hash, active FROM users WHERE email=?`, email);
  if (!u || !verifyPassword(password, u.password_hash)) {
    hit(`login:email:${email}`, FIFTEEN_MIN);
    hit(`login:ip:${ip}`, FIFTEEN_MIN);
    // Failed attempts on a real account are logged for that company (unknown emails belong to no company).
    if (u) audit({ companyId: u.company_id, user: { userId: u.id, name: u.name }, kind: "login_failed", summary: "Failed sign-in (wrong password)", details: `${email} from ${ip}` });
    return { error: "Wrong email or password.", values: { email } };
  }
  clearLimit(`login:email:${email}`);
  if (!u.active) {
    audit({ companyId: u.company_id, user: { userId: u.id, name: u.name }, kind: "login_failed", summary: "Sign-in refused (account disabled)", details: email });
    return { error: "This account has been disabled. Ask your administrator.", values: { email } };
  }
  await startSession(u.id);
  audit({ companyId: u.company_id, user: { userId: u.id, name: u.name }, kind: "login", summary: "Signed in", details: email });
  redirect("/");
}

export async function register(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = {
    company: String(fd.get("company") ?? ""), name: String(fd.get("name") ?? ""),
    email: String(fd.get("email") ?? ""), password: String(fd.get("password") ?? ""),
  };
  const keep = { company: v.company, name: v.name, email: v.email };
  // On a public server set SIGNUP_CODE so only people you give the code to can create a company.
  const required = process.env.SIGNUP_CODE ?? "";
  if (required && !sameText(String(fd.get("code") ?? "").trim(), required)) {
    return { error: "That sign-up code is not right. Ask the software provider for your code.", values: keep };
  }
  const ip = await clientIp();
  const wait = blockedFor(`register:ip:${ip}`, 5, ONE_HOUR);
  if (wait) return { error: `Too many sign-ups from this connection. Try again in ${wait} minutes.`, values: keep };
  hit(`register:ip:${ip}`, ONE_HOUR);
  if (!v.company.trim() || !v.name.trim()) return { error: "Company and your name are required.", values: keep };
  if (!/^\S+@\S+\.\S+$/.test(v.email)) return { error: "Enter a valid email.", values: keep };
  if (v.password.length < 8) return { error: "Password must be at least 8 characters.", values: keep };
  try {
    const { userId, companyId } = createCompanyWithAdmin(v);
    await startSession(userId);
    audit({ companyId, user: { userId, name: v.name.trim() }, kind: "settings", summary: "Company created", details: `${v.company.trim()} (administrator ${v.email.trim().toLowerCase()})` });
  } catch (err) {
    return { error: msgOf(err), values: keep };
  }
  redirect("/");
}

export async function logout() {
  const s = await getSession();
  if (s) audit({ companyId: s.companyId, user: who(s), kind: "logout", summary: "Signed out" });
  await endSession();
  redirect("/login");
}

// ---------------------------------------------------------------- CRUD
export async function saveEntity(_prev: FormState, fd: FormData): Promise<FormState> {
  const s = await requireSession();
  const key = String(fd.get("__entity"));
  const id = Number(fd.get("__id")) || null;
  const values: Record<string, string> = {};
  fd.forEach((v, k) => { if (typeof v === "string") values[k] = v; });
  let target: string;
  try {
    const e = entityOrThrow(key);
    assertEntity(s, e, "edit");
    if (e.noCreate && !id) throw new Error(`${e.plural} are created automatically.`);
    let lines: any[] = [];
    try { lines = JSON.parse(String(fd.get("__lines") ?? "[]")); } catch { throw new Error("Invalid line data."); }
    if (!Array.isArray(lines) || lines.length > 500) throw new Error("Invalid line data.");
    const before = id ? getRow(s.companyId, e, id) : null;
    const newId = tx(() => {
      const savedId = saveRow(s.companyId, e, id, { data: fd, lines });
      if (e.key === "assets" && !id) postAssetAcquisition(s.companyId, savedId);
      return savedId;
    });
    const after = getRow(s.companyId, e, newId);
    if (after) {
      audit({
        companyId: s.companyId, user: who(s), kind: before ? "update" : "create",
        summary: `${before ? "Edited" : "Created"} ${e.label.toLowerCase()}`, entity: key, recordId: newId, label: recordLabel(after.row),
        details: before ? diffRecord(s.companyId, e, before, after) : describeRecord(s.companyId, e, after),
      });
    }
    target = `/e/${key}/${newId}?msg=${enc("Saved.")}`;
  } catch (err) {
    auditDenied(s, err, key, id);
    return { error: msgOf(err), values };
  }
  revalidatePath(`/e/${key}`);
  redirect(target);
}

export async function deleteEntity(fd: FormData) {
  const s = await requireSession();
  const key = String(fd.get("__entity"));
  const id = Number(fd.get("__id"));
  let target = `/e/${key}?msg=${enc("Deleted.")}`;
  try {
    assertEntity(s, key, "full");
    const e = entityOrThrow(key);
    const before = getRow(s.companyId, e, id);
    deleteRow(s.companyId, e, id);
    audit({
      companyId: s.companyId, user: who(s), kind: "delete", summary: `Deleted ${e.label.toLowerCase()}`, entity: key, recordId: id,
      label: recordLabel(before?.row), details: before ? describeRecord(s.companyId, e, before) : null,
    });
  } catch (err) {
    auditDenied(s, err, key, id);
    target = `/e/${key}/${id}?error=${enc(msgOf(err))}`;
  }
  revalidatePath(`/e/${key}`);
  redirect(target);
}

export async function doAction(fd: FormData) {
  const s = await requireSession();
  const key = String(fd.get("__entity"));
  const id = Number(fd.get("__id"));
  const action = String(fd.get("__action"));
  let target: string;
  try {
    const e = entityOrThrow(key);
    const def = e.actions?.find((a) => a.key === action);
    if (!def) throw new Error("Unknown action.");
    assertEntity(s, e, actionNeeds(def));
    const before = getRow(s.companyId, e, id);
    const res = runAction(s.companyId, key, id, action);
    const after = getRow(s.companyId, e, id);
    const statusChange = before?.row.status !== after?.row.status ? `\nStatus: ${before?.row.status ?? "—"} → ${after?.row.status ?? "—"}` : "";
    audit({
      companyId: s.companyId, user: who(s), kind: "action", summary: def.label, entity: key, recordId: id,
      label: recordLabel(after?.row ?? before?.row), details: `${res.message}${statusChange}`,
    });
    // Documents an action creates (e.g. a draft credit note) get their own "created" entry.
    const made = res.redirect?.match(/^\/e\/(\w+)\/(\d+)$/);
    if (made && entityMap[made[1]]) {
      const ne = entityOrThrow(made[1]);
      const doc = getRow(s.companyId, ne, Number(made[2]));
      if (doc) {
        audit({
          companyId: s.companyId, user: who(s), kind: "create", summary: `Created ${ne.label.toLowerCase()} from ${e.label.toLowerCase()} ${recordLabel(before?.row)}`,
          entity: ne.key, recordId: doc.row.id, label: recordLabel(doc.row), details: describeRecord(s.companyId, ne, doc),
        });
      }
    }
    target = res.redirect ? `${res.redirect}?msg=${enc(res.message)}` : `/e/${key}/${id}?msg=${enc(res.message)}`;
  } catch (err) {
    auditDenied(s, err, key, id);
    target = `/e/${key}/${id}?error=${enc(msgOf(err))}`;
  }
  revalidatePath("/", "layout");
  redirect(target);
}

export async function doListAction(fd: FormData) {
  const s = await requireSession();
  const key = String(fd.get("__entity"));
  const action = String(fd.get("__action"));
  let target: string;
  try {
    assertEntity(s, key, "full");
    const e = entityOrThrow(key);
    const res = runListAction(s.companyId, key, action);
    audit({ companyId: s.companyId, user: who(s), kind: "action", summary: e.listActions?.find((a) => a.key === action)?.label ?? action, entity: key, details: res.message });
    target = `/e/${key}?msg=${enc(res.message)}`;
  } catch (err) {
    auditDenied(s, err, key);
    target = `/e/${key}?error=${enc(msgOf(err))}`;
  }
  revalidatePath("/", "layout");
  redirect(target);
}

// ---------------------------------------------------- Bank reconciliation
export async function saveBankTicks(fd: FormData) {
  const s = await requireSession();
  const id = Number(fd.get("__id"));
  let target = `/e/bank_reconciliations/${id}?msg=${enc("Ticks saved.")}`;
  try {
    assertEntity(s, "bank_reconciliations", "edit");
    const ids = fd.getAll("line").map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0);
    setTicks(s.companyId, id, ids);
    const rec = get<{ number: string; difference: number }>(`SELECT number, difference FROM bank_reconciliations WHERE id=? AND company_id=?`, id, s.companyId);
    audit({
      companyId: s.companyId, user: who(s), kind: "update", summary: "Ticked bank items", entity: "bank_reconciliations", recordId: id,
      label: rec?.number, details: `${ids.length} item(s) ticked; difference now ${Number(rec?.difference ?? 0).toFixed(2)}`,
    });
  } catch (err) {
    auditDenied(s, err, "bank_reconciliations", id);
    target = `/e/bank_reconciliations/${id}?error=${enc(msgOf(err))}`;
  }
  revalidatePath(`/e/bank_reconciliations/${id}`);
  redirect(target);
}

// ------------------------------------------------------------------ POS
export async function posSale(input: {
  warehouseId: number; method: string; customer?: string; discount: number; taxPercent: number; lines: PosLine[];
}): Promise<{ ok: true; id: number; number: string; total: number } | { ok: false; error: string }> {
  const s = await requireSession();
  try {
    assertModule(s, "pos", "edit", "make POS sales");
    const r = posCheckout(s.companyId, input);
    audit({
      companyId: s.companyId, user: who(s), kind: "pos_sale", summary: "POS sale", entity: "pos_sales", recordId: r.id, label: r.number,
      details: `Total ${r.total.toFixed(2)} by ${input.method}, ${input.lines.length} item line(s)${input.discount ? `, discount ${Number(input.discount).toFixed(2)}` : ""}`,
    });
    revalidatePath("/", "layout");
    return { ok: true, ...r };
  } catch (err) {
    auditDenied(s, err, "pos_sales");
    return { ok: false, error: msgOf(err) };
  }
}

// ------------------------------------------------------------- settings
export async function saveCompany(_prev: FormState, fd: FormData): Promise<FormState> {
  const s = await requireAdmin();
  const name = String(fd.get("name") ?? "").trim();
  if (!name) return { error: "Company name is required." };
  const further = Number(fd.get("further_tax_percent") ?? 0);
  if (!Number.isFinite(further) || further < 0 || further > 100) return { error: "Further tax % must be between 0 and 100." };
  const before = get<any>(`SELECT name, ntn, address, phone, currency, further_tax_percent FROM companies WHERE id=?`, s.companyId);
  const after = {
    name, ntn: String(fd.get("ntn") ?? ""), address: String(fd.get("address") ?? ""), phone: String(fd.get("phone") ?? ""),
    currency: String(fd.get("currency") ?? "PKR").trim().toUpperCase().slice(0, 5) || "PKR", further_tax_percent: further,
  };
  run(`UPDATE companies SET name=?, ntn=?, address=?, phone=?, currency=?, further_tax_percent=? WHERE id=?`,
    after.name, after.ntn, after.address, after.phone, after.currency, after.further_tax_percent, s.companyId);
  audit({
    companyId: s.companyId, user: who(s), kind: "settings", summary: "Company profile changed",
    details: changes(before, after, { name: "Company name", ntn: "NTN", address: "Address", phone: "Phone", currency: "Currency", further_tax_percent: "Further tax %" }),
  });
  revalidatePath("/", "layout");
  return {};
}

/** "Label: old → new" lines for the keys that changed. */
function changes(before: Record<string, unknown> | undefined, after: Record<string, unknown>, labels: Record<string, string>): string {
  const show = (v: unknown) => (v == null || v === "" ? "—" : String(v));
  const out = Object.keys(labels).filter((k) => show(before?.[k]) !== show(after[k])).map((k) => `${labels[k]}: ${show(before?.[k])} → ${show(after[k])}`);
  return out.length ? out.join("\n") : "No changes";
}

const permText = (p: Perms) => PERM_MODULES.filter((m) => p[m.key] && p[m.key] !== "none").map((m) => `${m.label}: ${p[m.key]}`).join(", ") || "no access";

/** Module access levels from the form's perm_<module> selects; anything unknown becomes "none". */
function permsFrom(fd: FormData): Perms {
  const p: Perms = {};
  for (const m of PERM_MODULES) {
    const v = String(fd.get(`perm_${m.key}`) ?? "none");
    p[m.key] = (LEVELS as string[]).includes(v) ? (v as Level) : "none";
  }
  return p;
}

export async function addUser(_prev: FormState, fd: FormData): Promise<FormState> {
  const s = await requireAdmin();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const name = String(fd.get("name") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const role = fd.get("role") === "admin" ? "admin" : "user";
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return { error: "Name and a valid email are required.", values: { name, email } };
  if (password.length < 8) return { error: "Password must be at least 8 characters.", values: { name, email } };
  if (get(`SELECT id FROM users WHERE email=?`, email)) return { error: "That email is already registered.", values: { name, email } };
  const perms = permsFrom(fd);
  const newId = run(
    `INSERT INTO users (company_id,name,email,password_hash,role,permissions,active) VALUES (?,?,?,?,?,?,1)`,
    s.companyId, name, email, hashPassword(password), role, JSON.stringify(perms),
  ).id;
  audit({
    companyId: s.companyId, user: who(s), kind: "user", summary: "User added", entity: "users", recordId: newId, label: `${name} (${email})`,
    details: role === "admin" ? "Role: Administrator" : `Role: User\nAccess: ${permText(perms)}`,
  });
  revalidatePath("/settings");
  return { message: `${name} can now sign in with ${email}.` };
}

export async function updateUser(_prev: FormState, fd: FormData): Promise<FormState> {
  const s = await requireAdmin();
  const id = Number(fd.get("__id"));
  const u = get<any>(`SELECT id, name, email, role, active, permissions FROM users WHERE id=? AND company_id=?`, id, s.companyId);
  if (!u) return { error: "User not found." };
  const name = String(fd.get("name") ?? "").trim();
  const role = fd.get("role") === "admin" ? "admin" : "user";
  const active = fd.get("active") === "on" ? 1 : 0;
  const password = String(fd.get("password") ?? "");
  if (!name) return { error: "Name is required." };
  if (password && password.length < 8) return { error: "A new password must be at least 8 characters." };
  if (u.role === "admin" && u.active && (role !== "admin" || !active)) {
    const others = get<any>(`SELECT COUNT(*) c FROM users WHERE company_id=? AND role='admin' AND active=1 AND id<>?`, s.companyId, id)!.c;
    if (!others) return { error: "There must always be at least one active administrator." };
  }
  const perms = permsFrom(fd);
  tx(() => {
    run(`UPDATE users SET name=?, role=?, active=?, permissions=? WHERE id=? AND company_id=?`, name, role, active, JSON.stringify(perms), id, s.companyId);
    if (password) run(`UPDATE users SET password_hash=? WHERE id=?`, hashPassword(password), id);
    // A disabled user, or one whose password was reset, is signed out everywhere (except yourself).
    if ((!active || password) && id !== s.userId) run(`DELETE FROM sessions WHERE user_id=?`, id);
  });
  const roleName = (r: string) => (r === "admin" ? "Administrator" : "User");
  let details = changes(
    { name: u.name, role: roleName(u.role), active: u.active ? "Yes" : "No", access: u.role === "admin" ? "full" : permText(parsePerms(u.permissions)) },
    { name, role: roleName(role), active: active ? "Yes" : "No", access: role === "admin" ? "full" : permText(perms) },
    { name: "Name", role: "Role", active: "Can sign in", access: "Access" },
  );
  if (password) details = details === "No changes" ? "Password reset" : `${details}\nPassword reset`;
  audit({ companyId: s.companyId, user: who(s), kind: "user", summary: "User changed", entity: "users", recordId: id, label: `${name} (${u.email})`, details });
  revalidatePath("/", "layout");
  return { message: password ? "Saved. The new password works from now on." : "Saved." };
}

// ------------------------------------------------------------------ FBR
export async function fbrSend(fd: FormData) {
  const s = await requireSession();
  const id = Number(fd.get("__id"));
  const action = fd.get("__action") === "post" ? "post" : "validate";
  const docIn = fd.get("__doc") ?? "sales_invoices";
  const doc: FbrDoc = isFbrDoc(docIn) ? docIn : "sales_invoices";
  try {
    assertEntity(s, doc, "full");
  } catch (err) {
    auditDenied(s, err, doc, id);
    redirect(`/e/${doc}/${id}?error=${enc(msgOf(err))}`);
  }
  const r = await callFbr(s.companyId, id, action, doc);
  const detail = r.message.startsWith("Fix these") && r.problems?.length ? `${r.message} ${r.problems.join(" • ")}` : r.message;
  const rec = get<{ number: string }>(`SELECT number FROM "${doc}" WHERE id=? AND company_id=?`, id, s.companyId);
  audit({
    companyId: s.companyId, user: who(s), kind: "fbr", entity: doc, recordId: id, label: rec?.number,
    summary: `${action === "post" ? "Submitted to FBR" : "Checked with FBR"}: ${r.ok ? "accepted" : "not accepted"}`, details: detail,
  });
  revalidatePath(`/e/${doc}/${id}`);
  redirect(`/e/${doc}/${id}?${r.ok ? "msg" : "error"}=${enc(detail.slice(0, 1200))}`);
}

export async function saveFbr(_prev: FormState, fd: FormData): Promise<FormState> {
  const s = await requireAdmin();
  if (fd.get("__intent") === "test") {
    const r = await testConnection(s.companyId);
    return r.ok ? { message: r.message } : { error: r.message };
  }
  const env = fd.get("env") === "production" ? "production" : "sandbox";
  const province = String(fd.get("province") ?? "");
  const scenario = String(fd.get("scenario") ?? "SN001");
  if (!FBR_PROVINCES.includes(province)) return { error: "Choose a valid province." };
  if (!FBR_SCENARIOS.includes(scenario)) return { error: "Choose a valid sandbox scenario." };
  const tokenIn = String(fd.get("token") ?? "").trim();
  if (tokenIn && (tokenIn.length < 10 || /\s/.test(tokenIn))) return { error: "That does not look like a valid FBR token." };
  const before = get<any>(`SELECT fbr_env, province, fbr_scenario FROM companies WHERE id=?`, s.companyId);
  run(`UPDATE companies SET fbr_env=?, province=?, fbr_scenario=? WHERE id=?`, env, province || null, scenario, s.companyId);
  if (tokenIn) run(`UPDATE companies SET fbr_token_enc=? WHERE id=?`, encryptSecret(tokenIn), s.companyId);
  if (fd.get("clear_token") === "on") run(`UPDATE companies SET fbr_token_enc=NULL WHERE id=?`, s.companyId);
  // The token itself is never written to the log.
  let details = changes(before, { fbr_env: env, province: province || null, fbr_scenario: scenario }, { fbr_env: "Environment", province: "Province", fbr_scenario: "Sandbox scenario" });
  const tokenNote = fd.get("clear_token") === "on" ? "Token removed" : tokenIn ? "New token saved" : "";
  if (tokenNote) details = details === "No changes" ? tokenNote : `${details}\n${tokenNote}`;
  audit({ companyId: s.companyId, user: who(s), kind: "settings", summary: "FBR settings changed", details });
  revalidatePath("/settings");
  return { message: "FBR settings saved." };
}
