/**
 * Numbers typed into a text field (`lib/ui/typed-numbers`).
 */

import { parseDecimalAmount, parseWholeNumber } from '@/lib/ui/typed-numbers'

describe('parseWholeNumber', () => {
  it.each([
    ['1000000', 1_000_000],
    [' 1,000,000 ', 1_000_000],
    ['1 000 000', 1_000_000],
    ['1\u202f000\u202f000', 1_000_000],
    ['1.000.000', 1_000_000],
    ["1'000'000", 1_000_000],
    ['1_000_000', 1_000_000],
    ['12,500', 12_500],
    ['0', 0],
  ])('reads %s', (text, value) => {
    expect(parseWholeNumber(text)).toBe(value)
  })

  it.each(['', '100k', '1e6', '-3', '1.5', '1,5', '12 hours', '1,00,000', '1,000.000', '1,000 000', '9'.repeat(20)])('refuses %j whole', (text) => {
    expect(parseWholeNumber(text)).toBeNull()
  })
})

describe('parseDecimalAmount', () => {
  it.each([
    ['2.50', 2.5],
    [' 2 ', 2],
    ['2.', 2],
    ['.5', 0.5],
    ['1,000.50', 1000.5],
    ['1,000,000', 1_000_000],
    ['0', 0],
  ])('reads %s', (text, value) => {
    expect(parseDecimalAmount(text)).toBe(value)
  })

  it.each(['', '.', ',5', '2,50', '1,00.5', '1.000.000', '1.5.0', '$2', '2.50 USD', '1e3', '-2', 'Infinity', '9'.repeat(400)])('refuses %j whole', (text) => {
    expect(parseDecimalAmount(text)).toBeNull()
  })
})
