import { all, get } from "./db";
import { refOptions, SALES_TAX_DOCS } from "./crud";
import type { Entity } from "./schema";
import type { ItemPrice, SalesTaxInfo } from "@/components/EntityForm";

/** Dropdown options, item prices and (for sales documents) further-tax info needed to render an entity form. */
export function loadFormSupport(companyId: number, e: Entity) {
  const options: Record<string, { id: number; label: string }[]> = {};
  for (const f of e.fields) if (f.type === "ref") options[`h:${f.name}`] = refOptions(companyId, f);
  for (const f of e.lines ?? []) if (f.type === "ref") options[`l:${f.name}`] = refOptions(companyId, f);
  const itemPrices: Record<number, ItemPrice> = {};
  if (e.lines?.some((f) => f.name === "item_id")) {
    for (const i of all<Record<string, any>>(`SELECT id, name, sale_price, avg_cost, tax_percent, fed_percent, extra_tax_percent, no_further_tax FROM items WHERE company_id=?`, companyId)) {
      itemPrices[i.id] = {
        name: i.name, sale_price: i.sale_price ?? 0, avg_cost: i.avg_cost ?? 0, tax_percent: i.tax_percent ?? 0,
        fed_percent: i.fed_percent ?? 0, extra_percent: i.extra_tax_percent ?? 0, no_further: !!i.no_further_tax,
      };
    }
  }
  const priceKey = ["purchase_orders", "purchase_bills"].includes(e.key) ? ("avg_cost" as const) : ("sale_price" as const);
  let salesTax: SalesTaxInfo | null = null;
  if (SALES_TAX_DOCS.includes(e.key)) {
    const rate = Number(get<{ r: number }>(`SELECT further_tax_percent r FROM companies WHERE id=?`, companyId)?.r ?? 0);
    const unregistered = all<{ id: number }>(`SELECT id FROM customers WHERE company_id=? AND registration_type='Unregistered'`, companyId).map((c) => c.id);
    const withholding: Record<number, number> = {};
    for (const c of all<{ id: number; p: number }>(`SELECT id, st_withholding_percent p FROM customers WHERE company_id=? AND st_withholding_percent > 0`, companyId)) {
      withholding[c.id] = Math.min(Number(c.p), 100);
    }
    salesTax = { furtherRate: rate, unregistered, withholding };
  }
  return { options, itemPrices, priceKey, salesTax };
}
