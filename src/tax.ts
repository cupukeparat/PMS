export interface TaxRule { id: string; name: string; rateBp: number; compound: boolean }
export interface TaxLine { taxId: string; name: string; rateBp: number; amount: number }
export interface TaxedAmount { net: number; total: number; taxes: TaxLine[] }

/**
 * Hitung service charge dan pajak. Urutan `rules` penting: aturan `compound` dihitung
 * dari harga + pungutan sebelumnya (contoh umum: service 10%, lalu pajak hotel 10% dari harga + service).
 */
export function applyTaxes(price: number, rules: TaxRule[], includesTax: boolean): TaxedAmount {
  const lines = (net: number): TaxLine[] => {
    let running = net;
    return rules.map((r) => {
      const amount = Math.round(((r.compound ? running : net) * r.rateBp) / 10_000);
      running += amount;
      return { taxId: r.id, name: r.name, rateBp: r.rateBp, amount };
    });
  };
  const sum = (ls: TaxLine[]) => ls.reduce((s, l) => s + l.amount, 0);
  if (!includesTax) {
    const taxes = lines(price);
    return { net: price, total: price + sum(taxes), taxes };
  }
  let multiplier = 1;
  for (const r of rules) multiplier += ((r.compound ? multiplier : 1) * r.rateBp) / 10_000;
  const taxes = lines(Math.round(price / multiplier));
  // Selisih pembulatan masuk ke harga bersih supaya total tetap sama persis dengan harga jual.
  return { net: price - sum(taxes), total: price, taxes };
}
