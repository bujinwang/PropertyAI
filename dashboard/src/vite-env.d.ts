/// <reference types="vite/client" />

// Vite injects `import.meta.env` at build time. Without this reference the
// `ImportMeta.env` member is missing under `strict`, which previously accounted
// for ~29 dashboard type errors across the services and hooks.
