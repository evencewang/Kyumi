/**
 * What the rest of the app reaches for: the Inbox panel the Activity page
 * shows, the rail's unread count, and the opening of an item, which the page
 * hands the panel. The reads, the read-state changes, the row's words and
 * the wire mapping stay inside the feature, where only it and its own tests
 * use them.
 */
export { InboxPanel } from './components/InboxPanel'
export { useInboxCount } from './use-inbox-count'
export { useInboxOpen } from './use-inbox-open'
