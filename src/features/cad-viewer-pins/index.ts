// Public API of the CAD viewer's pins (cad-lab-port-v2 cards 5.x): the pins
// service the node viewer's host passes to the lab module.
export {
  createCadPinsService,
  deleteQuestion,
  type DeleteQuestion,
  isPinVersionRefusal,
  staleLine,
  undoSkippedLine,
  withChange,
  type CadPinBucket,
  type CadPinsRuntime,
  type CadPinsService,
  type CadPinsServices,
  type CadPinsServiceOptions,
} from './pins-service'
export { createCadPinsRuntime, type CadPinsRuntimeInput } from './pins-runtime-client'
export { withCarriedList, withCarriedPins } from './carried-reads'
export {
  issueCalloutLink,
  issueTileFromIssue,
  olderRevisionView,
  pinCameraWire,
  pinRowOf,
  pinViewFromIssue,
  sendableCalloutId,
  type CadPinScope,
  type PinCameraWire,
} from './lib/pin-view'
export {
  createCadIssueList,
  type CadIssueList,
  type CadIssueListOptions,
  type CadIssueListState,
} from './issue-list-controller'
export {
  createCadIssueListRuntime,
  type CadIssueBucketCounts,
  type CadIssueListQuery,
  type CadIssueListRuntime,
  type CadIssueListSet,
} from './issue-list-runtime-client'
export {
  composeIssueList,
  EMPTY_TEXT,
  PK13_FOLD_ALONE,
  PK14_EMPTY_FOLD_HIDES,
  type CadIssueBucket,
  type CadIssueListSets,
  type CadIssueListTileSet,
  type CadPlacePinFilters,
} from './lib/issue-list-data'
export {
  backToRevisionLabel,
  nextRevisionTrip,
  openRevisionLabel,
  pinnedOnRevisionWords,
  type RevisionStop,
  type RevisionTripStep,
} from './revision-trip'
