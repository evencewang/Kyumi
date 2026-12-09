import {
  dfmComposerDraftKey,
  useDfmComposerDraftStore,
} from './dfm-composer-draft-store'
import {
  dfmReplyDraftKey,
  useDfmReplyDraftStore,
} from './dfm-reply-draft-store'
import { applyPendingDfmPinDraftIdentity } from './pending-pin-draft-store'

/** Apply an auth lifecycle fact without exposing DFM store internals to auth. */
export function applyDfmDraftIdentity(userId: string | null): void {
  applyPendingDfmPinDraftIdentity(userId)
  if (!userId) return

  useDfmComposerDraftStore.setState((state) => ({
    drafts: Object.fromEntries(
      Object.entries(state.drafts).filter(([key, draft]) =>
        draft.ownerUserId === userId && dfmComposerDraftKey(draft) === key,
      ),
    ),
  }))
  useDfmReplyDraftStore.setState((state) => ({
    drafts: Object.fromEntries(
      Object.entries(state.drafts).filter(([key, draft]) =>
        draft.ownerUserId === userId && dfmReplyDraftKey(draft) === key,
      ),
    ),
  }))
}
