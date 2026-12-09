// Compatibility re-export: org-context owns selection behavior while the
// shared transport owns the persisted selector consumed at dispatch time.
export {
  ACTIVE_ORG_STORAGE_KEY_PREFIX,
  activeOrgStorageKey,
  readSavedActiveOrgId,
  removeSavedActiveOrgId,
  writeSavedActiveOrgId,
} from '@/lib/active-organization'
