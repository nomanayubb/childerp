// Production start file. `npm start` runs this; so can a hosting panel (set "startup file" to server.js).
// The host tells us the port in the PORT environment variable; on your own PC it is 9500.
// Build first:  npm run build
const { createServer } = require("node:http");
const next = require("next");

process.env.NODE_ENV = "production";
process.env.NEXT_TELEMETRY_DISABLED = "1";

const port = Number(process.env.PORT) || 9500;
const app = next({ dev: false, dir: __dirname });
const handle = app.getRequestHandler();

app
  .prepare()
  .then(() => {
    createServer((req, res) => {
      handle(req, res).catch((err) => {
        console.error("request failed:", err);
        if (!res.headersSent) res.statusCode = 500;
        res.end("Internal Server Error");
      });
    }).listen(port, () => console.log(`Child ERP is running on port ${port}`));
  })
  .catch((err) => {
    console.error("Could not start:", err);
    process.exit(1);
  });
