// The names a value goes by when a change of type finds no place for it: the core asks for them by key, for a custom field's name
// or a note's line, and reads a note's `label: value` lines by them too. Each is a string the extension shows elsewhere, or one
// of its own (`convert_field*`) where it shows none, worded as the app words it.
import type { ConvertLabels } from '../../shared/convert-api'
import { t } from '../../shared/ui/i18n'

const messages: Record<string, string> = {
  account: 'tools_field_label',
  address: 'items_address',
  algorithm: 'keys_algorithm',
  birthDate: 'items_fieldBirthDate',
  brand: 'items_fieldBrand',
  cardholder: 'items_fieldCardholder',
  certificate: 'extras_kind_certificate',
  checkedAddresses: 'convert_fieldCheckedAddresses',
  checkedOn: 'convert_fieldCheckedOn',
  city: 'items_fieldCity',
  codes: 'extras_kind_backup_codes',
  company: 'items_fieldCompany',
  counter: 'convert_fieldCounter',
  country: 'items_fieldCountry',
  cvv: 'items_securityCode',
  digits: 'convert_fieldDigits',
  document: 'items_document',
  driversLicence: 'items_doc_driversLicence',
  email: 'items_fieldEmail',
  expires: 'items_fieldExpiry',
  expiresOn: 'items_fieldExpiresOn',
  familyName: 'items_fieldFamilyName',
  fingerprint: 'keys_fingerprint',
  fullName: 'items_fieldName',
  givenName: 'items_fieldGivenName',
  idCard: 'items_doc_idCard',
  issuedOn: 'items_fieldIssuedOn',
  issuer: 'tools_field_issuer',
  issuingAuthority: 'items_fieldIssuingAuthority',
  issuingCountry: 'items_fieldIssuingCountry',
  keyKind: 'keys_kind',
  middleName: 'items_fieldMiddleName',
  neverFill: 'convert_fieldNeverFill',
  number: 'items_fieldNumber',
  passport: 'items_doc_passport',
  password: 'popup_password',
  period: 'convert_fieldPeriod',
  phone: 'items_fieldPhone',
  pin: 'items_fieldPin',
  postalCode: 'items_fieldPostalCode',
  privateKey: 'keys_privateTitle',
  publicKey: 'itemhist_field_public',
  region: 'items_fieldRegion',
  secret: 'account_steps_secretLabel',
  service: 'tools_field_service',
  sourceEmail: 'convert_fieldSourceEmail',
  taxNumber: 'items_doc_taxNumber',
  title: 'items_fieldTitle',
  type: 'items_fieldDocumentType',
  usedOn: 'convert_fieldUsedOn',
  username: 'popup_username',
  validFrom: 'items_fieldValidFrom',
  website: 'popup_fieldWebsite',
  websiteRule: 'convert_fieldWebsiteRule',
  wordlist: 'convert_fieldWordlist',
}

export function convertLabels(): ConvertLabels {
  const labels: ConvertLabels = {}
  for (const [key, name] of Object.entries(messages)) {
    const label = t(name)
    if (label !== '') labels[key] = label
  }
  return labels
}
