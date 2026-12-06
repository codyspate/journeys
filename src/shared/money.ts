const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** Integer cents as dollars, such as "$1,234.50" or "−$20.00". */
export function formatMoney(cents: number): string {
  const text = dollars.format(Math.abs(cents) / 100)
  return cents < 0 ? `−${text}` : text
}

/** Basis points as a percentage, such as "8%" or "7.25%". */
export const formatRate = (bps: number) => `${Number((bps / 100).toFixed(2))}%`
