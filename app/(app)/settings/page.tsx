import { requireSession, listUsers } from "@/lib/auth";
import { get } from "@/lib/db";
import { CompanyForm, EditUserForm, FbrForm, UserForm } from "@/components/SettingsForms";
import { fbrSettings } from "@/lib/fbr";
import { PERM_MODULES, type Perms } from "@/lib/permissions";

/** e.g. "Sales: edit · CRM: edit · Inventory & Warehouse: view" */
function accessSummary(p: Perms): string {
  const parts = PERM_MODULES.filter((m) => p[m.key] && p[m.key] !== "none").map((m) => `${m.label}: ${p[m.key]}`);
  return parts.length ? parts.join(" · ") : "No access yet";
}

export default async function SettingsPage() {
  const s = await requireSession();
  const company = get<any>(`SELECT name, ntn, address, phone, currency, further_tax_percent FROM companies WHERE id=?`, s.companyId)!;
  const users = listUsers(s.companyId);
  const admin = s.role === "admin";
  const fbr = fbrSettings(s.companyId);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-2xl font-bold">Settings</h1>
      <section><h2 className="mb-2 font-semibold">Company profile</h2><CompanyForm company={company} canEdit={admin} /></section>
      <section>
        <h2 className="mb-1 font-semibold">FBR digital invoicing</h2>
        <p className="mb-2 text-sm text-slate-500">Uses the company NTN and address above. Start in Sandbox; switch to Production only after FBR has approved your sandbox scenarios.</p>
        <FbrForm settings={fbr} canEdit={admin} />
      </section>
      <section>
        <h2 className="mb-1 font-semibold">Users and permissions</h2>
        <p className="mb-2 text-sm text-slate-500">
          Administrators can do everything, including these settings. For other users, choose per module: <strong>View only</strong>,{" "}
          <strong>Create &amp; edit</strong> (drafts; cannot post, approve, cancel or delete) or <strong>Full</strong>.
        </p>
        <div className="card mb-3 divide-y divide-slate-200">
          {users.map((u) => (
            <details key={u.id} className="group">
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <span className="font-medium">{u.name}</span>
                <span className="text-sm text-slate-500">{u.email}</span>
                <span className="badge">{u.role === "admin" ? "Administrator" : "User"}</span>
                {!u.active && <span className="badge !bg-red-100 !text-red-700">Disabled</span>}
                {u.role !== "admin" && <span className="text-xs text-slate-500">{accessSummary(u.perms)}</span>}
                {admin && <span className="ml-auto text-sm text-teal-700 group-open:hidden">Edit ▸</span>}
              </summary>
              {admin && <div className="border-t border-slate-100 bg-slate-50"><EditUserForm user={u} isSelf={u.id === s.userId} /></div>}
            </details>
          ))}
        </div>
        {admin ? (
          <>
            <h3 className="mb-2 mt-4 font-semibold">Add a user</h3>
            <UserForm />
          </>
        ) : <p className="text-sm text-slate-500">Only administrators can add or change users.</p>}
      </section>
    </div>
  );
}
