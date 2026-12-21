// The runtime's one entry. The polyfill comes first, on purpose: noble-curves decides once, when
// its module loads, whether `globalThis.crypto.getRandomValues` exists, and on Hermes it does not
// until this file installs it. Nothing from `@buridan/core` may be imported above it.
import './crypto-polyfill';

export { createAppSession, createControlledAppSession } from './app-session';
export type {
  AppSession,
  AppWriteResult,
  Banner,
  BootState,
  Mode,
  SessionControl,
} from './app-session';
export type { SyncUiNotice } from '@buridan/core';
export { createPairingSession, PAIRING_NOT_AVAILABLE_TEXT } from './pairing-session';
export type { PairingFailure, PairingNotice, PairingSession, PairingView } from './pairing-session';
export { classifyBoot } from './boot';
export { buildRuntimeConfig, runtimeConfig, DEV_RELAY_ID } from './config';
export type { RuntimeConfig } from './config';
export { realPlatform } from './platform/compose';
export type { Platform } from './platform/compose';
export { appLauncher, createLauncher } from './launch';
export type { Launch, Launcher } from './launch';
export {
  DB_UNREADABLE_TEXT,
  LaunchProvider,
  SessionGate,
  UPDATE_NEEDED_DETAIL,
  UPDATE_NEEDED_TEXT,
  useLaunch,
} from './session-context';
