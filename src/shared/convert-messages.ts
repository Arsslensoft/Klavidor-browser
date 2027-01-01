// What each request of a change of type may carry, as parsers (src/shared/convert-api.ts). messages.ts gives the parsers its own
// requests are made of, the forms' inputs among them, and asks for these specs, as it does for the Trash's.
import { convertTargetKinds, type ConvertLabels, type ConvertPageApi } from './convert-api'
import type { Primitives, ToolsField } from './tools-messages'

export type ConvertPageSpecs = { [K in keyof ConvertPageApi]: Record<string, ToolsField> }

/** The forms' own parsers (messages.ts). */
export interface ConvertInputParsers {
  itemRef: ToolsField['parse']
  login: ToolsField['parse']
  card: ToolsField['parse']
  identity: ToolsField['parse']
  fields: ToolsField['parse']
}

/** A converted note can hold a whole private key: more than a note that is typed (the core holds it to that otherwise). */
export const maxConvertedText = 200_000

export function convertPageSpecs(p: Primitives, inputs: ConvertInputParsers): ConvertPageSpecs {
  const { bad, text, id, bool, oneOf, obj, req, opt } = p
  /** The names of the labels and their texts: a few short words each. */
  const labels = (value: unknown): ConvertLabels | typeof bad => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad
    const entries = Object.entries(value)
    if (entries.length > 100) return bad
    for (const [key, label] of entries)
      if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(key) || text(200)(label) === bad) return bad
    return Object.fromEntries(entries) as ConvertLabels
  }
  const from = {
    ref: req(inputs.itemRef),
    to: req(oneOf(...convertTargetKinds)),
    labels: req(labels),
    passphrase: opt(text(4096)),
    password: opt(text(4096)),
  }
  return {
    convertTargets: { ref: req(inputs.itemRef) },
    convertDraft: from,
    convertSave: {
      ...from,
      seen: req(text(64, 1)),
      login: opt(inputs.login),
      note: opt(
        obj({
          title: req(text(512)),
          text: req(text(maxConvertedText)),
          pinned: opt(bool),
          reprompt: opt(bool),
          fields: opt(inputs.fields),
        }),
      ),
      code: opt(
        obj({
          name: req(text(512, 1)),
          note: opt(text(maxConvertedText)),
          fields: opt(inputs.fields),
        }),
      ),
      backupCodes: opt(
        obj({
          name: req(text(200)),
          text: req(text(maxConvertedText)),
          note: opt(text(maxConvertedText)),
          fields: opt(inputs.fields),
        }),
      ),
      card: opt(inputs.card),
      identity: opt(inputs.identity),
      contact: opt(
        obj({
          name: req(text(512)),
          company: opt(text(2048)),
          email: opt(text(2048)),
          phone: opt(text(2048)),
          address: opt(text(2048)),
          note: opt(text(maxConvertedText)),
          fields: opt(inputs.fields),
        }),
      ),
      key: opt(
        obj({
          name: req(text(512)),
          asSsh: opt(bool),
          note: opt(text(maxConvertedText)),
          fields: opt(inputs.fields),
        }),
      ),
      old: opt(oneOf('delete', 'keep')),
    },
    convertUndo: { undo: req(id) },
  }
}
