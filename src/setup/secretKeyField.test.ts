import { describe, expect, it } from 'vitest'
import { secretKeyIn } from './secretKeyField'

const key = `KL2-${Array.from({ length: 11 }, () => 'ABCDE').join('-')}`

describe('a pasted Emergency Sheet', () => {
  it('gives its setup line, else its key, else nothing', () => {
    const line = `klavidor-setup:1?server=https%3A%2F%2Fkm.example&email=a%40b.c&key=${key}`
    expect(secretKeyIn(`Secret Key: ${key}\nTo set up a device:\n${line}\n====`)).toBe(line)
    expect(secretKeyIn(`Secret Key: ${key.toLowerCase()}\n`)).toBe(key.toLowerCase())
    expect(secretKeyIn('a master password')).toBeNull()
  })
})
