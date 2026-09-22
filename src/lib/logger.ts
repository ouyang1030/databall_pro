/**
 * Simple logging utility for the frontend.
 *
 * - Dev: logs go to the browser console only.
 * - Prod (when `VITE_ENABLE_LOGS=true|1` is set at build time): logs go
 *   to the browser console AND are forwarded to `tauri-plugin-log`, which
 *   writes them to the platform log file (Windows: `%AppData%\com.databallpro.app\logs\Databallpro.log`).
 *   This lets users send a log file for diagnosis without needing DevTools.
 */

import {
  trace as pluginTrace,
  debug as pluginDebug,
  info as pluginInfo,
  warn as pluginWarn,
  error as pluginError,
} from '@tauri-apps/plugin-log'

type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'

interface LogEntry {
  level: LogLevel
  message: string
  timestamp: Date
  context?: Record<string, unknown>
}

const PROD_LOG_FLAG = import.meta.env.VITE_ENABLE_LOGS
const LOGS_ENABLED =
  import.meta.env.DEV || PROD_LOG_FLAG === 'true' || PROD_LOG_FLAG === '1'
// Only forward to plugin-log in production builds. In dev, the plugin-log
// `Webview` target would echo entries back to the console and we'd see every
// line twice.
const FORWARD_TO_FILE = !import.meta.env.DEV && LOGS_ENABLED

class Logger {
  private enabled = LOGS_ENABLED
  private forwardToFile = FORWARD_TO_FILE

  /**
   * Log a trace message (most verbose)
   */
  trace(message: string, context?: Record<string, unknown>): void {
    this.log('trace', message, context)
  }

  /**
   * Log a debug message (development only)
   */
  debug(message: string, context?: Record<string, unknown>): void {
    this.log('debug', message, context)
  }

  /**
   * Log an info message
   */
  info(message: string, context?: Record<string, unknown>): void {
    this.log('info', message, context)
  }

  /**
   * Log a warning message
   */
  warn(message: string, context?: Record<string, unknown>): void {
    this.log('warn', message, context)
  }

  /**
   * Log an error message
   */
  error(message: string, context?: Record<string, unknown>): void {
    this.log('error', message, context)
  }

  private log(
    level: LogLevel,
    message: string,
    context?: Record<string, unknown>
  ): void {
    const entry: LogEntry = {
      level,
      message,
      timestamp: new Date(),
      context,
    }

    if (!this.enabled) return
    this.logToConsole(entry)
    if (this.forwardToFile) {
      this.forwardToPluginLog(entry)
    }
  }

  private forwardToPluginLog(entry: LogEntry): void {
    // Everything on this path lands in a file that outlives the session and
    // that users attach to bug reports, so it gets the same treatment the Rust
    // side gives its own writes (`src-tauri/src/utils/redact.rs`). The console
    // path above keeps the untouched values for local debugging.
    const text = entry.context
      ? `${entry.message} ${safeStringify(redactForFile(entry.context))}`
      : entry.message
    const fn =
      entry.level === 'trace'
        ? pluginTrace
        : entry.level === 'debug'
          ? pluginDebug
          : entry.level === 'info'
            ? pluginInfo
            : entry.level === 'warn'
              ? pluginWarn
              : pluginError
    // Fire-and-forget: a missing/late Tauri context (e.g. unit tests) must
    // not break the call site.
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    fn(text).catch(() => {})
  }

  private logToConsole(entry: LogEntry): void {
    const timestamp = entry.timestamp.toISOString()
    const prefix = `[${timestamp}] [${entry.level.toUpperCase()}]`

    const args = entry.context
      ? [prefix, entry.message, entry.context]
      : [prefix, entry.message]

    switch (entry.level) {
      case 'trace':
      case 'debug':
        console.debug(...args)
        break
      case 'info':
        console.info(...args)
        break
      case 'warn':
        console.warn(...args)
        break
      case 'error':
        console.error(...args)
        break
    }
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** `/Users/alice/...`, `/home/alice/...`, `C:\Users\alice\...` → `~/...`. */
const HOME_PREFIX =
  /(^|[\s"'(=])((?:\/Users\/|\/home\/)[^/\s"')]+|[A-Za-z]:\\Users\\[^\\\s"')]+)/g

/** A URL's query string, which is where tokens and signatures live. */
const URL_QUERY = /(\bhttps?:\/\/[^\s"')]+?)\?[^\s"')]*/gi

/**
 * Scrub a value before it is written to the on-disk log.
 *
 * Mirrors the intent of `src-tauri/src/utils/redact.rs` on the frontend side:
 * the two ends write to the SAME file, and only the Rust half was being
 * filtered. The frontend was logging whole preference objects (which carry
 * `last_project_path`) and the Code Window's `location.href` (which carries
 * `?projectDir=<absolute path>`), so a user's real name reached the log
 * through their home directory.
 *
 * Deliberately conservative: it redacts what is demonstrably sensitive
 * (identifying path prefixes, URL query strings) rather than trying to guess
 * at field names. Prefer not logging a whole object in the first place.
 */
export function redactForFile(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map(redactForFile)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactForFile(v)
    }
    return out
  }
  return value
}

function redactString(value: string): string {
  return value
    .replace(URL_QUERY, '$1?<redacted>')
    .replace(HOME_PREFIX, (_m, lead: string) => `${lead}~`)
}

// Export a singleton logger instance
export const logger = new Logger()
