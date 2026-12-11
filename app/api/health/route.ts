import fs from "node:fs";
import { get } from "@/lib/db";
import { dataDir } from "@/lib/paths";

/** For the server/uptime monitor: 200 when the app and its database answer. No data or paths are exposed. */
export async function GET() {
  try {
    get(`SELECT 1 AS ok`);
    fs.accessSync(dataDir(), fs.constants.W_OK); // the data folder must be writable, or nothing can be saved
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
