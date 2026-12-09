export const DESIGN_SYSTEM_SOURCE = {
  version: 'v0.23',
  sourcePath: '/Users/evencewang/projects/kyumi/mockups/kyumi-ui-redesign/kyumi.css',
  sha256: '5485a218c9440406c6935d0775e39344379f6ac6b2055b05b217f7fbb9cd48b2',
  manifestSha256: 'f2192365a5d32eec4f75d58dbc434aa112ecae8fc3d180d2670bb4062ce203c8',
} as const

export const MNT_DESIGN_SYSTEM_SOURCE = {
  version: 'v1.9',
  sourcePath: '/Users/evencewang/projects/kyumi/mockups/mnt-plus-more/kyumi.css',
  sha256: '65bad3db404d561264fc8a7d7aefe7dbf5fbcc8fb1c46dcd39ac2eeadc65d24e',
  manifestSha256: '562cc09064e05dfb240eb2ccc7d6740a9b481f00b5950652f512f816d04b9428',
} as const

export function assertSystemVersion(runtimeVersion: string): void {
  const normalizedVersion = runtimeVersion.trim().replaceAll("'", '').replaceAll('"', '')

  if (normalizedVersion !== DESIGN_SYSTEM_SOURCE.version) {
    throw new Error(
      `Kyumi design-system source mismatch: expected ${DESIGN_SYSTEM_SOURCE.version}, received ${normalizedVersion || 'an empty version'}.`,
    )
  }
}

export function assertMntSystemVersion(runtimeVersion: string): void {
  const normalizedVersion = runtimeVersion.trim().replaceAll("'", '').replaceAll('"', '')

  if (normalizedVersion !== MNT_DESIGN_SYSTEM_SOURCE.version) {
    throw new Error(
      `Kyumi MNT design-system source mismatch: expected ${MNT_DESIGN_SYSTEM_SOURCE.version}, received ${normalizedVersion || 'an empty version'}.`,
    )
  }
}
