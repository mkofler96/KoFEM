/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GIT_VERSION?: string;
  // Google Analytics (GA4) measurement ID, e.g. "G-XXXXXXXXXX". When unset,
  // analytics and the cookie-consent banner are omitted from the build.
  readonly VITE_GA_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.module.css" {
  const classes: Record<string, string>;
  export default classes;
}

// Where the service worker is served (vite-service-worker.ts): "/sw.js" in a
// build, null on the dev server, which has none.
declare const __KOFEM_SERVICE_WORKER__: string | null;

// Whether this build contains the feature flags (vite-feature-flags.ts): true
// in development builds and the :dev image, false in a production build, which
// then bundles nothing only a flag reaches.
declare const __KOFEM_FEATURE_FLAGS__: boolean;
