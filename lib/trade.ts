// Pure calculation of trade-document totals. Shared by the server (to store
// totals), the FBR payload builder (so FBR sees exactly the same numbers) and
// the browser form (live preview). Keep this file free of server imports.

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export interface TradeLineInput {
  qty: unknown; rate: unknown; tax_percent: unknown;
  fed_percent?: unknown;      // Federal Excise Duty, % of the line's value
  extra_percent?: unknown;    // extra tax (specific goods), % of the line's value
  further_percent?: unknown;  // further tax on supplies to unregistered buyers, % of value
  withheld_percent?: unknown; // sales tax withheld at source by the buyer, % of the line's sales tax
}
export interface TradeLineResult { amount: number; discount: number; net: number; tax: number; fed: number; extra: number; further: number; withheld: number }
export interface TradeTotals {
  subtotal: number; discount: number; tax: number; fed: number; extra: number; further: number; total: number;
  withheld: number; // sales tax the buyer keeps back and pays to FBR; the buyer pays total - withheld
  lines: TradeLineResult[];
}

const pct = (base: number, rate: unknown) => round2((base * Math.max(num(rate), 0)) / 100);

/**
 * Header discount is spread across lines in proportion to line value (the last
 * line takes the rounding remainder). Sales tax, FED, extra tax and further tax
 * are each charged per line on the discounted value.
 */
export function computeTrade(lines: TradeLineInput[], discountInput: unknown): TradeTotals {
  const amounts = lines.map((l) => round2(num(l.qty) * num(l.rate)));
  const subtotal = round2(amounts.reduce((s, a) => s + a, 0));
  const discount = Math.min(Math.max(num(discountInput), 0), subtotal);
  let allocated = 0;
  const out = lines.map((l, i) => {
    const share = subtotal > 0
      ? i === lines.length - 1 ? round2(discount - allocated) : round2((discount * amounts[i]) / subtotal)
      : 0;
    allocated = round2(allocated + share);
    const net = round2(amounts[i] - share);
    const tax = pct(net, l.tax_percent);
    return {
      amount: amounts[i], discount: share, net, tax,
      fed: pct(net, l.fed_percent), extra: pct(net, l.extra_percent), further: pct(net, l.further_percent),
      withheld: Math.min(pct(tax, l.withheld_percent), tax),
    };
  });
  const sum = (k: "tax" | "fed" | "extra" | "further" | "withheld") => round2(out.reduce((s, l) => s + l[k], 0));
  const tax = sum("tax"), fed = sum("fed"), extra = sum("extra"), further = sum("further"), withheld = sum("withheld");
  return { subtotal, discount, tax, fed, extra, further, withheld, total: round2(subtotal - discount + tax + fed + extra + further), lines: out };
}

/**
 * Further tax (Sales Tax Act s.3(1A)) applies to taxable supplies made to
 * unregistered buyers, at the rate the company sets, unless the item is marked exempt.
 */
export function furtherPercentFor(rate: unknown, buyerUnregistered: boolean, line: { tax_percent?: unknown }, itemExempt: boolean): number {
  return buyerUnregistered && num(rate) > 0 && num(line.tax_percent) > 0 && !itemExempt ? num(rate) : 0;
}
