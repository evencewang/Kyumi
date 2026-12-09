import { Component, type ReactNode } from 'react'

/**
 * Presence UI renders nothing rather than ever breaking the workspace (fail-open contract, design D8): an error in
 * the avatar stack or the cursor layer is swallowed here.
 */
export class PresenceBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}
