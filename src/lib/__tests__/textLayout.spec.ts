import { describe, expect, it } from 'vitest'

import { letterSpacingOf, letterSpacingWidth, measureTextWidth } from '@/lib/textLayout'

describe('Buchstabenabstand in der Textmessung', () => {
  const style = { fontSize: 10 }

  it('zählt den Abstand einmal je Zeichen, auch nach dem letzten (wie CSS und Tc)', () => {
    expect(letterSpacingWidth('abc', { letterSpacing: 2 })).toBe(6)
    expect(letterSpacingWidth('', { letterSpacing: 2 })).toBe(0)
    // Zeichen außerhalb der BMP zählen als ein Zeichen.
    expect(letterSpacingWidth('a😀', { letterSpacing: 1 })).toBe(2)
  })

  it('verbreitert gemessene Texte; ohne oder ungültiger Abstand bleibt alles beim Alten', () => {
    const plain = measureTextWidth('Hallo', style)
    expect(measureTextWidth('Hallo', { ...style, letterSpacing: 1.5 })).toBeCloseTo(plain + 7.5)
    expect(measureTextWidth('Hallo', { ...style, letterSpacing: -1 })).toBeCloseTo(plain - 5)
    expect(letterSpacingOf({})).toBe(0)
    expect(letterSpacingOf({ letterSpacing: Number.NaN })).toBe(0)
  })
})
