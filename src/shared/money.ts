/**
 * Integer cents as dollars, such as "$1,234.50" or "−$20.00". Written out by hand so it also works on the sim's
 * tablet, whose browser may have no number formatting of its own.
 */
export function formatMoney(cents: number): string {
  const whole = Math.round(Math.abs(cents))
  const dollars = String(Math.floor(whole / 100)).replace(/\B(?=(\d{3})+$)/g, ',')
  const text = `$${dollars}.${String(whole % 100).padStart(2, '0')}`
  return cents < 0 ? `−${text}` : text
}

/** Basis points as a percentage, such as "8%" or "7.25%". */
export const formatRate = (bps: number) => `${Number((bps / 100).toFixed(2))}%`
