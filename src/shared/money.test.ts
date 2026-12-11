import { describe, expect, it } from 'vitest'
import { formatMoney, formatRate } from './money'

describe('formatMoney', () => {
  it('writes cents as dollars with commas', () => {
    expect(formatMoney(0)).toBe('$0.00')
    expect(formatMoney(5)).toBe('$0.05')
    expect(formatMoney(123450)).toBe('$1,234.50')
    expect(formatMoney(100000000)).toBe('$1,000,000.00')
  })

  it('marks money owed with a minus sign', () => {
    expect(formatMoney(-2000)).toBe('−$20.00')
  })
})

describe('formatRate', () => {
  it('writes basis points as a percentage', () => {
    expect(formatRate(800)).toBe('8%')
    expect(formatRate(725)).toBe('7.25%')
  })
})
