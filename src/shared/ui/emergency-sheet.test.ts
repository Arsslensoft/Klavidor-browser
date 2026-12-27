import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('printing the Emergency Sheet', () => {
  it('takes the rest of the page out, as what is only hidden still prints empty pages', () => {
    const css = readFileSync(join(import.meta.dirname, 'emergency-sheet.css'), 'utf8')
    const print = css.slice(css.indexOf('@media print'))
    expect(print).toContain('display: none')
    expect(print).not.toContain('visibility')
  })
})
