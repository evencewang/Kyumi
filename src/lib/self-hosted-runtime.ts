export const selfHostedAnonKey = typeof document === 'undefined'
  ? undefined
  : document.querySelector<HTMLMetaElement>('meta[name="kyumi-anon-key"]')?.content
