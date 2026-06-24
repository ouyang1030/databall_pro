/**
 * Tauri event names exchanged between the Rust backend and the React UI.
 *
 * Each constant below has a matching Rust constant in
 * `src-tauri/src/commands/`. A Rust unit test reads this file at test time
 * and asserts the literal string still appears next to the Rust constant
 * value, so renaming on one side without the other fails CI rather than
 * silently breaking the event channel in production.
 *
 * Add new event names here as `export const FOO_EVENT = 'foo'` and mirror
 * the constant in the Rust module that emits it.
 */

/**
 * Helper browser → main window: the injected hook intercepted an HLS or
 * DASH manifest URL. Payload shape: `{ url: string; headers: Record<string, string> }`.
 *
 * Rust counterpart: `STREAM_DETECTED_EVENT` in
 * `src-tauri/src/commands/web_player.rs`.
 */
export const WEB_PLAYER_STREAM_DETECTED_EVENT = 'web-player-stream-detected'
