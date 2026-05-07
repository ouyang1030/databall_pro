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
    const text = entry.context
      ? `${entry.message} ${safeStringify(entry.context)}`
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

// Export a singleton logger instance
export const logger = new Logger()

// Export individual logging functions for convenience
export const { trace, debug, info, warn, error } = logger
