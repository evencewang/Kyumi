interface StableCommandIdentityInput<TIdentity, TResult> {
  identities: Map<string, TIdentity>
  intentKey: string
  createIdentity: () => TIdentity
  execute: (identity: TIdentity) => Promise<TResult>
}

function isUncertainCommandFailure(error: unknown): boolean {
  return error instanceof Error
    && 'certainty' in error
    && (error as { certainty?: unknown }).certainty === 'uncertain'
}

export async function runWithStableCommandIdentity<TIdentity, TResult>({
  identities,
  intentKey,
  createIdentity,
  execute,
}: StableCommandIdentityInput<TIdentity, TResult>): Promise<TResult> {
  const identity = identities.get(intentKey) ?? createIdentity()
  identities.set(intentKey, identity)
  try {
    const result = await execute(identity)
    identities.delete(intentKey)
    return result
  } catch (error) {
    if (!isUncertainCommandFailure(error)) identities.delete(intentKey)
    throw error
  }
}
