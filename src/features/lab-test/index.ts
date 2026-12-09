// The lab test page and gate (cards 4.8a, 4.8b). The page itself is lazy-imported by App.tsx on development builds
// only, so it is not re-exported here: a static import of this barrel never pulls the page into a production build.
export {
  labTestRequested,
  publishLabTestHandle,
  publishLabTestHost,
  type LabTestHandleLike,
} from './lab-test-gate'
