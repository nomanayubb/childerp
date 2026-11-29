"use client";

import { useActionState, useState } from "react";
import { addUser, saveCompany, saveFbr, updateUser, type FormState } from "@/lib/actions";
import { FBR_PROVINCES, FBR_SCENARIOS } from "@/lib/schema";
import { LEVELS, LEVEL_LABELS, PERM_MODULES, type Level, type Perms } from "@/lib/permissions";

const init: FormState = {};

export function CompanyForm({ company, canEdit }: { company: { name: string; ntn: string | null; address: string | null; phone: string | null; currency: string; further_tax_percent: number }; canEdit: boolean }) {
  const [state, action, pending] = useActionState(saveCompany, init);
  const f = (name: keyof typeof company) => ({ name, defaultValue: company[name] ?? "", disabled: !canEdit, className: "input" });
  return (
    <form action={action} className="card grid gap-4 p-5 sm:grid-cols-2">
      <div><label className="label" htmlFor="c_name">Company name</label><input id="c_name" required {...f("name")} /></div>
      <div><label className="label" htmlFor="c_ntn">NTN / Tax ID (printed on invoices)</label><input id="c_ntn" {...f("ntn")} /></div>
      <div><label className="label" htmlFor="c_phone">Phone</label><input id="c_phone" {...f("phone")} /></div>
      <div><label className="label" htmlFor="c_cur">Currency code</label><input id="c_cur" maxLength={5} {...f("currency")} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="c_addr">Address</label><textarea id="c_addr" rows={2} {...f("address")} /></div>
      <div>
        <label className="label" htmlFor="c_ft">Further tax % (unregistered buyers)</label>
        <input id="c_ft" type="number" step="any" min={0} max={100} {...f("further_tax_percent")} />
        <p className="mt-1 text-xs text-slate-500">Added to taxable sale lines when the customer is Unregistered. Enter the rate in force under the Sales Tax Act (check with your tax advisor); 0 turns it off.</p>
      </div>
      {state.error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{state.error}</p>}
      {canEdit && <div className="sm:col-span-2"><button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save company"}</button></div>}
    </form>
  );
}

// Ready-made access sets for common jobs. Modules not listed get "No access".
const PRESETS: { label: string; perms: Perms }[] = [
  { label: "Salesperson", perms: { crm: "edit", sales: "edit", inventory: "view" } },
  { label: "Cashier (POS)", perms: { pos: "edit", inventory: "view" } },
  { label: "Accountant", perms: { accounting: "full", sales: "full", procurement: "full", assets: "full", inventory: "view", hr: "view", pos: "view" } },
  { label: "Store keeper", perms: { inventory: "full", procurement: "view", manufacturing: "edit" } },
  { label: "HR officer", perms: { hr: "full" } },
  { label: "View everything", perms: Object.fromEntries(PERM_MODULES.map((m) => [m.key, "view"])) as Perms },
];

const fill = (p: Perms): Perms => Object.fromEntries(PERM_MODULES.map((m) => [m.key, p[m.key] ?? "none"])) as Perms;

/** One access level per module, posted as perm_<module>. Hidden for administrators (they have full access). */
function PermissionGrid({ initial, idPrefix }: { initial: Perms; idPrefix: string }) {
  const [perms, setPerms] = useState<Perms>(fill(initial));
  return (
    <div className="sm:col-span-2">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-slate-600">Quick set:</span>
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className="btn !px-2 !py-1 text-xs" onClick={() => setPerms(fill(p.perms))}>{p.label}</button>
        ))}
        <button type="button" className="btn !px-2 !py-1 text-xs" onClick={() => setPerms(fill({}))}>Clear</button>
      </div>
      <div className="overflow-x-auto rounded-md border border-slate-200">
        <table className="tbl">
          <thead><tr><th>Module</th><th>Access</th></tr></thead>
          <tbody>
            {PERM_MODULES.map((m) => (
              <tr key={m.key}>
                <td><label htmlFor={`${idPrefix}_${m.key}`}>{m.icon} {m.label}</label></td>
                <td>
                  <select id={`${idPrefix}_${m.key}`} name={`perm_${m.key}`} className="input !py-1" value={perms[m.key]}
                    onChange={(e) => setPerms({ ...perms, [m.key]: e.target.value as Level })}>
                    {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABELS[l]}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-slate-500">Reports follow module access: e.g. Financial Management access shows Profit &amp; Loss and the Balance Sheet; Sales access shows the Sales report.</p>
    </div>
  );
}

export function UserForm() {
  const [state, action, pending] = useActionState(addUser, init);
  const [role, setRole] = useState("user");
  const v = state.values ?? {};
  return (
    <form action={action} className="card grid gap-4 p-5 sm:grid-cols-2">
      <div><label className="label" htmlFor="u_name">Name</label><input id="u_name" name="name" required defaultValue={v.name} className="input" /></div>
      <div><label className="label" htmlFor="u_email">Email</label><input id="u_email" name="email" type="email" required defaultValue={v.email} className="input" /></div>
      <div><label className="label" htmlFor="u_pw">Temporary password (min 8)</label><input id="u_pw" name="password" type="password" minLength={8} required autoComplete="new-password" className="input" /></div>
      <div><label className="label" htmlFor="u_role">Role</label>
        <select id="u_role" name="role" className="input" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="user">User (choose access below)</option><option value="admin">Administrator (full access + settings)</option>
        </select></div>
      {role === "user" && <PermissionGrid initial={{}} idPrefix="new" />}
      {state.error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{state.error}</p>}
      {state.message && <p role="status" className="text-sm text-teal-700 sm:col-span-2">{state.message}</p>}
      <div className="sm:col-span-2"><button className="btn btn-primary" disabled={pending}>{pending ? "Adding…" : "Add user"}</button></div>
    </form>
  );
}

export interface UserRow { id: number; name: string; email: string; role: string; active: boolean; perms: Perms }

export function EditUserForm({ user, isSelf }: { user: UserRow; isSelf: boolean }) {
  const [state, action, pending] = useActionState(updateUser, init);
  const [role, setRole] = useState(user.role);
  const p = `u${user.id}`;
  return (
    <form action={action} className="grid gap-4 p-4 sm:grid-cols-2">
      <input type="hidden" name="__id" value={user.id} />
      <div><label className="label" htmlFor={`${p}_name`}>Name</label><input id={`${p}_name`} name="name" required defaultValue={user.name} className="input" /></div>
      <div><label className="label" htmlFor={`${p}_role`}>Role</label>
        <select id={`${p}_role`} name="role" className="input" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="user">User (choose access below)</option><option value="admin">Administrator (full access + settings)</option>
        </select></div>
      <div><label className="label" htmlFor={`${p}_pw`}>New password (leave blank to keep)</label>
        <input id={`${p}_pw`} name="password" type="password" minLength={8} autoComplete="new-password" className="input" /></div>
      <div className="flex items-end">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={user.active} disabled={isSelf} />
          Can sign in {isSelf && <span className="text-xs text-slate-500">(you cannot disable yourself)</span>}</label>
        {isSelf && <input type="hidden" name="active" value="on" />}
      </div>
      {role === "user" && <PermissionGrid initial={user.perms} idPrefix={p} />}
      {state.error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{state.error}</p>}
      {state.message && <p role="status" className="text-sm text-teal-700 sm:col-span-2">{state.message}</p>}
      <div className="sm:col-span-2"><button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save user"}</button></div>
    </form>
  );
}

export function FbrForm({ settings, canEdit }: { settings: { env: string; province: string; scenario: string; hasToken: boolean; tokenHint: string }; canEdit: boolean }) {
  const [state, action, pending] = useActionState(saveFbr, init);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        const intent = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
        const env = (e.currentTarget.elements.namedItem("env") as HTMLSelectElement).value;
        if (intent !== "test" && env === "production" && !window.confirm("Production sends REAL invoices to FBR. Continue?")) e.preventDefault();
      }}
      className="card grid gap-4 p-5 sm:grid-cols-2"
    >
      {/* Re-key the fields when saved values change so they show what was stored. */}
      <div key={`${settings.env}|${settings.province}|${settings.scenario}|${settings.tokenHint}`} className="contents">
      <div><label className="label" htmlFor="fb_env">Environment</label>
        <select id="fb_env" name="env" defaultValue={settings.env} disabled={!canEdit} className="input">
          <option value="sandbox">Sandbox (testing, nothing is filed)</option>
          <option value="production">Production (real invoices)</option>
        </select></div>
      <div><label className="label" htmlFor="fb_prov">Seller province</label>
        <select id="fb_prov" name="province" defaultValue={settings.province} disabled={!canEdit} className="input">
          {FBR_PROVINCES.map((p) => <option key={p} value={p}>{p || "— select —"}</option>)}
        </select></div>
      <div>
        <label className="label" htmlFor="fb_tok">Security token {settings.hasToken && <span className="normal-case text-teal-700">(saved, ends …{settings.tokenHint})</span>}</label>
        <input id="fb_tok" name="token" type="password" autoComplete="off" disabled={!canEdit} className="input"
          placeholder={settings.hasToken ? "Leave blank to keep the saved token" : "Paste the token issued by FBR/PRAL"} />
        {settings.hasToken && canEdit && <label className="mt-1 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" name="clear_token" /> Remove saved token</label>}
      </div>
      <div><label className="label" htmlFor="fb_sc">Default sandbox scenario</label>
        <select id="fb_sc" name="scenario" defaultValue={settings.scenario} disabled={!canEdit} className="input">
          {FBR_SCENARIOS.map((c) => <option key={c}>{c}</option>)}
        </select></div>
      </div>
      {state.error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{state.error}</p>}
      {state.message && <p role="status" className="text-sm text-teal-700 sm:col-span-2">{state.message}</p>}
      {canEdit && (
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button name="__intent" value="save" className="btn btn-primary" disabled={pending}>{pending ? "Working…" : "Save FBR settings"}</button>
          <button name="__intent" value="test" className="btn" disabled={pending || !settings.hasToken}>Test connection</button>
        </div>
      )}
    </form>
  );
}
