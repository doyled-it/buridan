// The runtime's one way to say what happened (app-runtime design section 7). It takes a name from
// a closed set, an optional path template and two numbers, and nothing else: no message, no
// object, no body, no id. A call site cannot pass a secret because there is no parameter for one.
//
// Nothing is written anywhere by default. The app attaches a sink in development builds (outside
// this folder, which holds no console calls); a release build attaches none.

/** Everything the runtime may report. Adding a name is a code change that a reviewer sees. */
export type LogEvent =
  | 'http_response'
  | 'http_failed'
  | 'socket_opened'
  | 'socket_closed'
  | 'socket_failed'
  | 'vault_read_failed'
  | 'vault_write_failed'
  | 'sql_open_failed'
  | 'sql_transaction_failed'
  | 'timer_rearmed'
  | 'timer_active_sweep';

export type LogDetail = { status?: number; ms?: number };

export type LogRecord = { event: LogEvent; path?: string } & LogDetail;

type Sink = (record: LogRecord) => void;

let sink: Sink | null = null;

/** Attaches (or with `null` removes) the one sink. */
export function setLogSink(next: Sink | null): void {
  sink = next;
}

const MAX_TEMPLATE_LENGTH = 120;
// A path segment that looks like an id: base64url or hex, 16 characters or more.
const ID_SEGMENT = /^[A-Za-z0-9_-]{16,}$/;

/**
 * Turns a request path into its template: the query and fragment go, every id-like segment
 * becomes `:id`, and the result is cut to 120 characters. A leading `METHOD ` is kept.
 */
export function templatePath(path: string): string {
  const cut = path.split(/[?#]/, 1)[0] ?? '';
  const out = cut
    .split('/')
    .map((segment) => (ID_SEGMENT.test(segment) ? ':id' : segment))
    .join('/');
  return out.length > MAX_TEMPLATE_LENGTH ? out.slice(0, MAX_TEMPLATE_LENGTH) : out;
}

export function log(event: LogEvent, path?: string, detail?: LogDetail): void {
  if (sink === null) return;
  const record: LogRecord = { event };
  if (path !== undefined) record.path = templatePath(path);
  if (detail?.status !== undefined && Number.isFinite(detail.status)) record.status = detail.status;
  if (detail?.ms !== undefined && Number.isFinite(detail.ms)) record.ms = detail.ms;
  try {
    sink(record);
  } catch {
    // A broken sink must not break the call being logged.
  }
}
