// The organization name rule, as kyumi-restapi-main's `organization_name`
// holds it, so a form refuses what the server would before sending it. The
// server stays the authority, and only it knows whether another organization
// already has the name (`ORG_NAME_TAKEN`).

// The server's bound on the cleaned name (`ORGANIZATION_NAME_LIMIT`), counted
// as the server counts it, in characters after trimming and squeezing.
export const ORGANIZATION_NAME_LIMIT = 200

const STARTS_WITH_LETTER_OR_DIGIT = /^[\p{L}\p{Nd}]/u
// Letters of any script with their marks, digits, spaces, and the punctuation
// company names carry ("Smith & Sons", "Acme Inc.", "O'Brien Machining",
// "Kyumi-Tech (EU)"); ’ is the apostrophe phones and Macs type for '.
const ALLOWED_CHARACTERS = /^[\p{L}\p{M}\p{Nd} \-&.',()’]*$/u

/** The name as it is sent: trimmed, each run of whitespace one space. */
export function cleanOrganizationName(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

/** Why a cleaned name cannot be sent, or null when it can. */
export function organizationNameProblem(name: string): string | null {
  if (!name) return 'Enter a name.'
  if ([...name].length > ORGANIZATION_NAME_LIMIT) return `Use ${ORGANIZATION_NAME_LIMIT} characters or fewer.`
  if (!STARTS_WITH_LETTER_OR_DIGIT.test(name)) return 'Start with a letter or number.'
  if (!ALLOWED_CHARACTERS.test(name)) return "Use only letters, numbers, spaces and - & . ' ’ , ( )."
  return null
}

/**
 * The line a refused create shows on the name field when the server refused
 * the name itself, or null when it refused for another reason.
 */
export function organizationNameRefusal(error: unknown): string | null {
  const code = error instanceof Error && 'code' in error ? error.code : null
  if (code === 'ORG_NAME_TAKEN') return 'That name is taken. Choose another.'
  if (code === 'ORG_NAME_INVALID') return error instanceof Error && error.message ? error.message : 'Choose another name.'
  return null
}
