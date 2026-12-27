// The field a Secret Key is typed or pasted into. A pasted Emergency Sheet is cut down to its setup line or its key here, since a
// one-line field drops the line breaks the sheet's text is read by.
import { t } from './i18n'
import { Field } from './ui'

/** The key, or the sheet's setup line, in a pasted text; null when it holds neither. */
export function secretKeyIn(pasted: string): string | null {
  const line = /klavidor-setup:1\?\S+/i.exec(pasted)?.[0]
  if (line !== undefined) return line
  return /KL2(?:-[0-9A-Z]{5}){11}(?![0-9A-Z])/i.exec(pasted)?.[0] ?? null
}

export function SecretKeyField(props: {
  value: string
  onInput: (value: string) => void
  hint?: string
  disabled?: boolean
  required?: boolean
}) {
  return (
    <div
      onPaste={(event) => {
        const found = secretKeyIn(event.clipboardData?.getData('text') ?? '')
        if (found === null) return
        event.preventDefault()
        props.onInput(found)
      }}
    >
      <Field
        label={t('setup_secretKey_label')}
        value={props.value}
        onInput={props.onInput}
        hint={props.hint}
        disabled={props.disabled}
        required={props.required}
        mono
      />
    </div>
  )
}
