// The runtime's one entry. The polyfill comes first, on purpose: noble-curves decides once, when
// its module loads, whether `globalThis.crypto.getRandomValues` exists, and on Hermes it does not
// until this file installs it. Nothing from `@buridan/core` may be imported above it.
import './crypto-polyfill';

export { createAppSession, createControlledAppSession } from './app-session';
export type { AppSession, AppWriteResult, BootState, Mode, SessionControl } from './app-session';
export { classifyBoot } from './boot';
export { buildRuntimeConfig, runtimeConfig, DEV_RELAY_ID } from './config';
export type { RuntimeConfig } from './config';
export { realPlatform } from './platform/compose';
export type { Platform } from './platform/compose';
