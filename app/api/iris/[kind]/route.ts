import type { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { canReport } from "@/lib/permissions";
import { irisPurchases, irisSales, toCsv } from "@/lib/iris";
import { audit } from "@/lib/audit";
import { monthStart, today } from "@/lib/format";

const isDate = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** CSV rows for FBR's IRIS sales / purchase invoice templates, for a tax period. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ kind: string }> }) {
  const s = await getSession();
  if (!s) return new Response("Please sign in.", { status: 401 });
  if (!canReport(s, "sales-tax")) return new Response("You don't have permission to export tax data.", { status: 403 });
  const { kind } = await ctx.params;
  if (kind !== "sales" && kind !== "purchases") return new Response("Not found.", { status: 404 });

  const sp = request.nextUrl.searchParams;
  const from = isDate(sp.get("from")) ? sp.get("from")! : monthStart();
  const to = isDate(sp.get("to")) ? sp.get("to")! : today();
  const data = kind === "sales" ? irisSales(s.companyId, from, to) : irisPurchases(s.companyId, from, to);
  audit({
    companyId: s.companyId, user: { userId: s.userId, name: s.name }, kind: "action",
    summary: `Exported IRIS ${kind} file`, details: `${from} to ${to}: ${data.rows.length} line(s), ${data.problems.length} problem(s)`,
  });
  const name = `IRIS_${kind === "sales" ? "Sales_DSI" : "Purchases_DPI"}_${from}_to_${to}.csv`;
  return new Response(toCsv(data), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
