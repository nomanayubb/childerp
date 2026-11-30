import { get } from "@/lib/db";

/** For the server/uptime monitor: 200 when the app and its database answer. No data is exposed. */
export async function GET() {
  try {
    get(`SELECT 1 AS ok`);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
