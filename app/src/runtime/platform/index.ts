// The platform adapters: every port core needs from the phone (app-runtime design 6.1). Nothing
// here holds state of its own beyond what a port implies; the sessions that use them live one
// level up.
export { systemClock } from './clock';
export { deviceModel } from './device-info';
export { log, setLogSink, templatePath } from './log';
export type { LogDetail, LogEvent, LogRecord } from './log';
export { rnOpenSocket } from './open-socket';
export { expoRandom } from './random';
export { fetchRelayHttp } from './relay-http';
export { appScheduler } from './scheduler';
export { expoSecretVault } from './secret-vault';
export { expoSqlDb } from './sql-db';
export { appTimer } from './timer';
export type { AppStateLike } from './timer';
