import path from "node:path";

/**
 * Where the database, the secret key and the backups live.
 * Default: <project>/data. On shared hosting set ERP_DATA_DIR to a folder OUTSIDE the app folder
 * (for example /home/u123456/erp-data) so a re-upload of the app can never wipe your companies' data.
 */
export function dataDir(): string {
  const custom = process.env.ERP_DATA_DIR?.trim();
  return custom ? path.resolve(custom) : path.join(process.cwd(), "data");
}
