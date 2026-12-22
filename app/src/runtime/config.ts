// The runtime's relay table and mode (app-runtime design 6.5, owner decision D6).
//
// Production relay 0 is EMPTY in the repository: no production relay address is ever committed.
// A release build gets its address when the owner deploys the relay and decides to ship it; until
// then relay 0 has no entry and the app stays solo (a pairing finds no relay and says so).
//
// The development entry exists only when `EXPO_PUBLIC_BURIDAN_DEV_RELAY` is '1'. Metro inlines
// `process.env.EXPO_PUBLIC_*` at bundle time, and only for the literal form, so the two reads
// below are spelled out exactly and never go through a helper or a destructure.

/** The id under which the development relay sits in the table. Never 0. */
export const DEV_RELAY_ID = 255;

export type RuntimeConfig = {
  /** Relay id to base URL. A missing or empty entry means "no relay for that id". */
  relays: Readonly<Record<number, string | undefined>>;
  /** Development builds may use the dev relay entry and plain `http`. */
  dev: boolean;
  /** The relay a new space is created on. */
  relayId: number;
};

/** The pure part, so a test can build a config for any environment. */
export function buildRuntimeConfig(env: {
  dev: boolean;
  devRelayUrl: string | undefined;
}): RuntimeConfig {
  const relays: Record<number, string | undefined> = { 0: '' };
  const url = env.devRelayUrl;
  if (env.dev === true && typeof url === 'string' && url !== '') relays[DEV_RELAY_ID] = url;
  const useDev = env.dev === true && relays[DEV_RELAY_ID] !== undefined;
  return { relays, dev: env.dev === true, relayId: useDev ? DEV_RELAY_ID : 0 };
}

/** The config of this build. */
export function runtimeConfig(): RuntimeConfig {
  const dev = process.env.EXPO_PUBLIC_BURIDAN_DEV_RELAY === '1';
  const devRelayUrl = process.env.EXPO_PUBLIC_BURIDAN_DEV_RELAY_URL;
  return buildRuntimeConfig({ dev, devRelayUrl });
}
