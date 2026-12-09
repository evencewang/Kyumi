import { selfHostedAnonKey } from './self-hosted-runtime'

export function getBackendApiBaseUrl(): string {
  const configuredBaseUrl = selfHostedAnonKey ? window.location.origin : import.meta.env.VITE_API_BASE_URL?.trim()

  if (!configuredBaseUrl) {
    throw new Error('VITE_API_BASE_URL is required. Start kyumi-restapi-main and set the backend URL before using file processing.')
  }

  return `${configuredBaseUrl.replace(/\/$/, '')}/v1`
}
