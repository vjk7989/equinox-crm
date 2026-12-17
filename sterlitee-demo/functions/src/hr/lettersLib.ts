// Placeholder filling for HR letter templates. Unknown placeholders stay visible so a typo in a template is noticed, not silently blanked.
export const LETTER_PLACEHOLDERS = ['name', 'designation', 'joinDate', 'entity', 'ctc', 'lastWorkingDay', 'date'] as const

export function fillTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (match, key: string) => (Object.prototype.hasOwnProperty.call(values, key) && values[key] !== '' ? values[key] : match))
}

// Blank lines separate paragraphs; single line breaks inside a paragraph are kept as spaces.
export const paragraphsOf = (text: string): string[] =>
  text.replace(/\r\n/g, '\n').split(/\n{2,}/).map(part => part.replace(/\n/g, ' ').trim()).filter(Boolean)
