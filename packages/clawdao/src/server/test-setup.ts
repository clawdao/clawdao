/**
 * Sidecar vitest setup — minimal stub.
 *
 * The renderer's setup file registers jest-dom matchers for React DOM
 * tests. The sidecar has no DOM, so this file is intentionally empty —
 * its existence unblocks `setupFiles: ['src/test-setup.ts']` references
 * in the broken-by-default sidecar vitest config.
 *
 * Tracked under docs/plans/v1/10-pi-native-capabilities.md as part of
 * Stage E's test infrastructure cleanup.
 */
export {};