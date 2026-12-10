// Runs the DEMO: the production build on port 9600 with the demo database (data/demo.db),
// a sign-up code (so nobody can create companies), and the local PRACTICE FBR gateway, so nothing
// ever reaches the real FBR. Build first:  npm run build   and create the data:  npx tsx scripts/seed-demo.mts --reset
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock } from "./mock-fbr.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
startMock(4010);
const next = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", "9600"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    ERP_DB_FILE: "demo.db",
    FBR_ENC_KEY: "d3adbeef".repeat(8),
    FBR_BASE_URL: "http://127.0.0.1:4010",
    SIGNUP_CODE: crypto.randomBytes(18).toString("base64url"), // nobody has it: sign-up stays closed
  },
});
next.on("exit", (code) => process.exit(code ?? 0));
