//! The app's local HTTP serving: request parsing, token check, content types,
//! Range replies and the accept loop.
//!
//! Two servers run inside the app — the media server that streams project
//! videos to the webview (`commands::video`) and the HLS server that serves
//! the live-capture preview (`commands::live::hls_server`). They were written
//! separately and drifted: both parsed a request line out of an 8 KB buffer,
//! checked a token, resolved a path and answered Range requests, but only one
//! of them confined the path correctly — the other rolled its own guard, which
//! `Path::starts_with` made into no guard at all (see `utils::path`). The
//! duplication was not the bug; the *divergence* was.
//!
//! So the shared parts live here and the two servers keep only what genuinely
//! differs: where their files come from and how a path is authorised.
//! `handle` is the single place a request is parsed, authenticated and turned
//! into bytes on the wire.

use crate::error::AppError;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Bytes streamed per write while sending a file body.
pub const STREAM_CHUNK_BYTES: usize = 64 * 1024;

/// Largest request head we will buffer. Requests here are short GETs; anything
/// larger is a client error or an attempt to make us allocate.
const MAX_REQUEST_HEAD_BYTES: usize = 8192;

/// How long a client has to finish sending its request head — in total, not
/// per `read()`. A per-read timeout alone let a client trickle one byte every
/// few seconds and hold a handler thread for hours.
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Connections a server handles at once. Each one is a thread; past this the
/// newest is dropped unanswered. Real clients here are one `<video>` element,
/// hls.js and FFmpeg, which together hold a handful — the cap only bounds what
/// a port scanner or a misbehaving page can make us spawn.
const MAX_CONCURRENT_CONNECTIONS: usize = 64;

/// Consecutive non-`WouldBlock` accept errors after which a *stoppable* server
/// gives up (100 × 50 ms ≈ 5 s). The process-lifetime media server never does:
/// an `EMFILE` burst or an aborted handshake is transient, and giving up would
/// leave every project video unplayable until the app restarts.
const MAX_CONSECUTIVE_ACCEPT_ERRORS: u32 = 100;

/// Raised to stop a stoppable server. One per server, never lowered: a new
/// server gets a new signal, so an old accept loop can never miss its stop.
pub type ShutdownSignal = Arc<AtomicBool>;

/// How long a single write to a client may block before we get control back.
///
/// Without a timeout at all, a client that opens a connection and then stops
/// reading parks its handler thread inside `write_all` forever, holding an
/// open file handle — and `serve` spawns a thread per connection, so a handful
/// of such clients is a slow resource leak.
///
/// This is *not* a deadline for the response: a timed-out write is retried,
/// see [`RESPONSE_IDLE_ATTEMPTS`].
const RESPONSE_WRITE_TIMEOUT: Duration = Duration::from_secs(30);

/// How many consecutive [`RESPONSE_WRITE_TIMEOUT`] stretches with **zero**
/// bytes accepted before we abandon a response — one hour of a socket that
/// takes nothing at all.
///
/// A blocked write is not the same as a dead client. The webview's `<video>`
/// stops reading as soon as its buffer is full and applies TCP backpressure
/// for as long as playback is paused — and pausing for a long time to
/// annotate a frame is what this app is *for*. Treating one timed-out write
/// as fatal broke the body against the `Content-Length` we had already
/// promised: the socket was dropped mid-file and the element had to
/// re-request to recover.
///
/// So progress, not elapsed time, is the signal. Any byte the peer accepts
/// resets the budget; a peer that has taken nothing for an hour is not a
/// paused player, and the thread is worth more than the connection.
const RESPONSE_IDLE_ATTEMPTS: u32 = 120;

/// CORS contract shared by every response, errors included — the webview needs
/// the headers on failures too, or it reports a CORS violation instead of the
/// status we sent.
///
/// `Connection: close` because both servers write one response per connection
/// and then drop the socket. A client that assumed keep-alive (FFmpeg's HLS
/// demuxer does, via `http_persistent`) would reuse it and read "connection
/// reset by peer"; this tells it to reconnect instead.
pub const CORS_HEADERS: &str = concat!(
    "Access-Control-Allow-Origin: *\r\n",
    "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
    "Access-Control-Allow-Headers: Range\r\n",
    "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n",
    "Connection: close\r\n",
);

const PREFLIGHT_RESPONSE: &str = concat!(
    "HTTP/1.1 204 No Content\r\n",
    "Access-Control-Allow-Origin: *\r\n",
    "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
    "Access-Control-Allow-Headers: Range\r\n",
    "Access-Control-Max-Age: 86400\r\n",
    "Connection: close\r\n",
    "\r\n",
);

/// A parsed request head.
pub struct Request {
    /// Verb, uppercased by the client; compared as sent.
    pub method: String,
    /// Request target exactly as received, query string included. The HLS
    /// playlist rewriter re-emits query values verbatim, so this stays raw.
    pub target: String,
    /// Header lines, name lowercased, value trimmed.
    headers: Vec<(String, String)>,
}

impl Request {
    /// Read and parse one request head from `stream`.
    ///
    /// Reads until the blank line that ends the head rather than trusting a
    /// single `read()` to have delivered it — TCP never promised that, and
    /// both servers used to assume it. Returns `None` when the peer hangs up,
    /// sends nothing, or sends more than [`MAX_REQUEST_HEAD_BYTES`].
    pub fn read(stream: &mut TcpStream) -> Option<Request> {
        let _ = stream.set_write_timeout(Some(RESPONSE_WRITE_TIMEOUT));
        // A second handle on the same socket, so the deadline can shorten the
        // read timeout while `stream` is borrowed for reading.
        let control = stream.try_clone().ok()?;
        read_head(stream, REQUEST_READ_TIMEOUT, |timeout| {
            let _ = control.set_read_timeout(Some(timeout));
        })
        .and_then(|head| Request::parse(&head))
    }

    fn parse(head: &[u8]) -> Option<Request> {
        let text = String::from_utf8_lossy(head);
        let mut lines = text.split("\r\n").flat_map(|line| line.split('\n'));
        let request_line = lines.next()?;
        let mut parts = request_line.split_whitespace();
        let method = parts.next()?.to_string();
        let target = parts.next()?.to_string();

        let headers = lines
            .filter_map(|line| {
                let (name, value) = line.split_once(':')?;
                Some((name.trim().to_ascii_lowercase(), value.trim().to_string()))
            })
            .collect();

        Some(Request {
            method,
            target,
            headers,
        })
    }

    /// The target with its query string removed and no leading `/`.
    pub fn path(&self) -> &str {
        self.target
            .split('?')
            .next()
            .unwrap_or("")
            .trim_start_matches('/')
    }

    /// A query parameter's **raw** (still percent-encoded) value.
    ///
    /// Raw on purpose: the HLS proxy carries a whole URL in `remote_url` and
    /// decodes it itself, and YouTube's CDN rejects a segment URL whose
    /// sub-delimiters have been round-tripped through a decoder.
    pub fn query_param(&self, name: &str) -> Option<&str> {
        let query = self.target.split('?').nth(1)?;
        query.split('&').find_map(|pair| {
            let (key, value) = match pair.split_once('=') {
                Some(split) => split,
                None => (pair, ""),
            };
            (key == name).then_some(value)
        })
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    pub fn is_preflight(&self) -> bool {
        self.method == "OPTIONS"
    }

    /// Whether the request carries `expected` as its `token` parameter.
    ///
    /// An absent `expected` rejects: both flows publish a token before their
    /// server starts, so "no token set" only happens in the window between a
    /// teardown clearing it and the accept loop noticing the shutdown flag.
    /// Serving unauthenticated during that window is strictly worse than
    /// refusing.
    pub fn token_matches(&self, expected: Option<&str>) -> bool {
        match (expected, self.query_param("token")) {
            (Some(expected), Some(given)) if !expected.is_empty() => {
                constant_time_eq(expected.as_bytes(), given.as_bytes())
            }
            _ => false,
        }
    }
}

/// Compare without an early exit, so the time taken says nothing about how
/// much of a guessed token was right. The length is not secret (every token
/// here is a 32-character hex UUID).
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Read one request head from `source` within `budget`, measured from the
/// first read. `set_timeout` is told how long the next read may block, so no
/// single read can outlast what is left of the budget.
///
/// Split from [`Request::read`] so the deadline logic can be tested against an
/// in-memory reader.
fn read_head<R: Read>(
    mut source: R,
    budget: Duration,
    mut set_timeout: impl FnMut(Duration),
) -> Option<Vec<u8>> {
    let deadline = Instant::now() + budget;
    let mut head = Vec::new();
    let mut buf = [0u8; 1024];
    loop {
        if let Some(end) = find_head_end(&head) {
            head.truncate(end);
            return Some(head);
        }
        if head.len() > MAX_REQUEST_HEAD_BYTES {
            return None;
        }
        let remaining = deadline.checked_duration_since(Instant::now())?;
        if remaining.is_zero() {
            return None;
        }
        set_timeout(remaining);
        match source.read(&mut buf) {
            Ok(0) | Err(_) => return None,
            Ok(n) => head.extend_from_slice(&buf[..n]),
        }
    }
}

fn find_head_end(buffer: &[u8]) -> Option<usize> {
    // Tolerate bare LF line endings as well as CRLF; some clients send them.
    buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4)
        .or_else(|| {
            buffer
                .windows(2)
                .position(|window| window == b"\n\n")
                .map(|index| index + 2)
        })
}

/// Answer an `OPTIONS` preflight.
pub fn write_preflight(stream: &mut TcpStream) {
    let _ = stream.write_all(PREFLIGHT_RESPONSE.as_bytes());
}

/// Write a status line with a short plain-text body, CORS headers attached.
pub fn write_error(stream: &mut TcpStream, status_line: &str, body: &str) {
    let header = format!(
        "{status_line}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n{CORS_HEADERS}\r\n",
        body.len()
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        let _ = stream.write_all(body.as_bytes());
    }
}

/// Map a path-policy rejection onto the response it deserves: a request that
/// escaped the serving root is Forbidden, one that simply is not there is Not
/// Found. Callers share this so the two servers cannot disagree about which
/// failure leaks which fact.
pub fn write_path_error(stream: &mut TcpStream, error: &AppError) {
    match error {
        AppError::FileNotFound(_) => write_error(stream, "HTTP/1.1 404 Not Found", "Not Found"),
        _ => write_error(stream, "HTTP/1.1 403 Forbidden", "Forbidden"),
    }
}

/// Write an in-memory body (a rewritten playlist, in practice).
pub fn write_body(stream: &mut TcpStream, content_type: &str, cache_control: &str, body: &str) {
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n{CORS_HEADERS}{cache_control}\r\n",
        body.len()
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        let _ = stream.write_all(body.as_bytes());
    }
}

/// Serve a file, honouring a `Range` header when the request carries a usable
/// one. This is the only place either server turns a path into bytes.
pub fn serve_file(
    stream: &mut TcpStream,
    request: &Request,
    path: &Path,
    content_type: &str,
    cache_control: &str,
) {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => {
            write_error(stream, "HTTP/1.1 404 Not Found", "Not Found");
            return;
        }
    };
    let total = match file.metadata().map(|meta| meta.len()) {
        Ok(size) => size as usize,
        Err(_) => {
            write_error(stream, "HTTP/1.1 500 Internal Server Error", "stat failed");
            return;
        }
    };

    if let Some((start, end)) = request
        .header("range")
        .and_then(|range| parse_range_header(range, total))
    {
        let len = (end - start + 1) as u64;
        if file.seek(SeekFrom::Start(start as u64)).is_err() {
            write_error(stream, "HTTP/1.1 500 Internal Server Error", "seek failed");
            return;
        }
        let header = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nContent-Length: {len}\r\nContent-Range: bytes {start}-{end}/{total}\r\nAccept-Ranges: bytes\r\n{CORS_HEADERS}{cache_control}\r\n"
        );
        if stream.write_all(header.as_bytes()).is_ok() {
            stream_range(&mut file, stream, len);
        }
        return;
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\n{CORS_HEADERS}{cache_control}\r\n"
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        stream_range(&mut file, stream, total as u64);
    }
}

/// Copy `remaining` bytes from `file` (already positioned) to `stream`.
/// Returns early on the first write error, which is the normal case when the
/// client cancels a request mid-segment.
fn stream_range(file: &mut File, stream: &mut TcpStream, remaining: u64) {
    let _ = copy_while_progressing(&mut file.take(remaining), stream, RESPONSE_IDLE_ATTEMPTS);
}

/// Copy everything `source` yields onto `out`, waiting through a peer that has
/// stopped reading — see [`write_while_progressing`].
///
/// `pub(crate)` because the HLS proxy streams a remote response body onto the
/// same sockets `serve` hands out, carrying the same send timeout: a
/// `std::io::copy` there ends the body at the first timed-out write, short of
/// the `Content-Length` already promised. One copy loop, so the two paths
/// cannot disagree about what a stalled reader means.
///
/// `idle_attempts` is the caller's, not this module's, because how long a
/// stalled peer is worth waiting for is a property of who is reading.
/// [`RESPONSE_IDLE_ATTEMPTS`] is an hour, which is right for a `<video>`
/// element paused on a frame and wrong for a caller holding a second,
/// credential-bearing connection open behind it.
pub(crate) fn copy_while_progressing<R: Read, W: Write>(
    source: &mut R,
    out: &mut W,
    idle_attempts: u32,
) -> std::io::Result<()> {
    let mut buf = [0u8; STREAM_CHUNK_BYTES];
    loop {
        let read = match source.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        write_while_progressing(out, &buf[..read], idle_attempts)?;
    }
}

/// Write every byte of `chunk`, waiting through a peer that has stopped
/// reading for a while.
///
/// `write_all` cannot do this: with `SO_SNDTIMEO` set, a peer whose receive
/// window is full makes it return `TimedOut` and it reports failure without
/// saying how much it managed — so the caller can neither retry nor resume,
/// and the only option left is to drop the connection mid-body. Writing in a
/// loop keeps the position, so a timeout becomes "nothing moved this time"
/// rather than "this response is over".
///
/// Gives up after `idle_attempts` consecutive timeouts with no byte accepted.
/// A real write error (the peer hung up) still fails immediately.
fn write_while_progressing<W: Write>(
    out: &mut W,
    chunk: &[u8],
    idle_attempts: u32,
) -> std::io::Result<()> {
    use std::io::ErrorKind;

    let mut written = 0;
    let mut idle = 0;
    while written < chunk.len() {
        match out.write(&chunk[written..]) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    ErrorKind::WriteZero,
                    "peer accepted no bytes",
                ))
            }
            Ok(n) => {
                written += n;
                idle = 0;
            }
            Err(error)
                if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock)
                    || error.kind() == ErrorKind::Interrupted =>
            {
                if error.kind() != ErrorKind::Interrupted {
                    idle += 1;
                    if idle >= idle_attempts {
                        return Err(error);
                    }
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Parse `bytes=start-end`, rejecting anything that does not name a range
/// inside a `total`-byte file.
pub fn parse_range_header(range: &str, total: usize) -> Option<(usize, usize)> {
    let stripped = range.strip_prefix("bytes=")?;
    let (start_str, end_str) = stripped.split_once('-')?;
    let start: usize = start_str.trim().parse().ok()?;
    let end: usize = if end_str.trim().is_empty() {
        total.saturating_sub(1)
    } else {
        end_str.trim().parse().ok()?
    };
    if start <= end && end < total {
        Some((start, end))
    } else {
        None
    }
}

/// Look a file extension up in a server's own content-type table.
pub fn content_type_for(
    path: &Path,
    table: &[(&str, &'static str)],
    fallback: &'static str,
) -> &'static str {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    match extension {
        Some(extension) => table
            .iter()
            .find(|(candidate, _)| *candidate == extension)
            .map(|(_, content_type)| *content_type)
            .unwrap_or(fallback),
        None => fallback,
    }
}

/// Accept connections until `shutdown` is raised, handing each to `handler` on
/// its own thread.
///
/// `shutdown: None` serves for the life of the process (the media server);
/// `Some(signal)` polls the signal between accepts (the HLS server, which stops
/// when its capture does). Requests that fail to parse are dropped without a
/// response — there is no request to answer.
///
/// Accept errors are not fatal. The loop used to `break` on the first one, and
/// for the media server that meant no video played again until the app was
/// restarted. They are now logged and retried; only a stoppable server gives
/// up, and only after [`MAX_CONSECUTIVE_ACCEPT_ERRORS`] in a row.
pub fn serve(
    name: &'static str,
    listener: TcpListener,
    shutdown: Option<ShutdownSignal>,
    handler: impl Fn(Request, TcpStream) + Send + Sync + 'static,
) {
    let handler = Arc::new(handler);
    let active = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        if shutdown.is_some() {
            listener.set_nonblocking(true).ok();
        }
        log::info!("{name} listening on {:?}", listener.local_addr());

        let mut consecutive_errors = 0u32;
        loop {
            if shutdown
                .as_ref()
                .is_some_and(|signal| signal.load(Ordering::SeqCst))
            {
                log::info!("{name} shutting down");
                break;
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    consecutive_errors = 0;
                    let Some(slot) = ConnectionSlot::claim(&active) else {
                        log::warn!(
                            "{name}: {MAX_CONCURRENT_CONNECTIONS} connections already open; \
                             dropping a new one"
                        );
                        continue;
                    };
                    let handler = Arc::clone(&handler);
                    std::thread::spawn(move || {
                        let _slot = slot;
                        // A non-blocking listener hands over non-blocking
                        // sockets; the handler reads and writes blocking.
                        let _ = stream.set_nonblocking(false);
                        if let Some(request) = Request::read(&mut stream) {
                            handler(request, stream);
                        }
                    });
                }
                Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(error) => {
                    consecutive_errors = consecutive_errors.saturating_add(1);
                    log::warn!("{name} accept error ({consecutive_errors} in a row): {error}");
                    if shutdown.is_some() && consecutive_errors >= MAX_CONSECUTIVE_ACCEPT_ERRORS {
                        log::error!("{name}: giving up after repeated accept errors");
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        }
    });
}

/// One of a server's [`MAX_CONCURRENT_CONNECTIONS`], released on drop so a
/// handler that panics still gives its slot back.
struct ConnectionSlot(Arc<AtomicUsize>);

impl ConnectionSlot {
    fn claim(active: &Arc<AtomicUsize>) -> Option<Self> {
        // A plain compare-exchange loop rather than `fetch_update`, which newer
        // toolchains deprecate for a `try_update` older ones do not have.
        let mut open = active.load(Ordering::SeqCst);
        while open < MAX_CONCURRENT_CONNECTIONS {
            match active.compare_exchange_weak(open, open + 1, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return Some(ConnectionSlot(Arc::clone(active))),
                Err(current) => open = current,
            }
        }
        None
    }
}

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A writer that stalls for a while and then drains, the way a paused
    /// `<video>` does when its buffer empties and playback resumes.
    /// A peer that stops accepting bytes for a while.
    ///
    /// `stall_after_bytes` is what makes a *mid-body* stall testable: without
    /// it every stall is spent on the first write of the first chunk, and a
    /// multi-chunk copy is never actually interrupted in the middle.
    struct StallingWriter {
        stalls_left: u32,
        stall_after_bytes: usize,
        written: Vec<u8>,
    }

    impl Write for StallingWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if self.stalls_left > 0 && self.written.len() >= self.stall_after_bytes {
                self.stalls_left -= 1;
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "receive window full",
                ));
            }
            self.written.extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_paused_reader_gets_the_whole_body_once_it_resumes() {
        // The response promised a Content-Length. Treating the first timed-out
        // write as fatal sent fewer bytes than that and dropped the socket,
        // which is what a long pause used to do to the main video.
        let mut writer = StallingWriter {
            stalls_left: 3,
            stall_after_bytes: 0,
            written: Vec::new(),
        };

        write_while_progressing(&mut writer, b"video bytes", 10).expect("resumes and completes");

        assert_eq!(writer.written, b"video bytes");
    }

    #[test]
    fn a_streamed_body_survives_a_pause_in_the_middle_of_it() {
        // What the proxy's segment path needs and `std::io::copy` cannot do:
        // the source is read in chunks, and a peer that stalls *between* two
        // of them must not end the body short of the Content-Length already
        // sent. The stall is armed past the first chunk boundary so it lands
        // where the comment says it does.
        let body: Vec<u8> = (0..(STREAM_CHUNK_BYTES * 2 + 17))
            .map(|i| (i % 251) as u8)
            .collect();
        let mut writer = StallingWriter {
            stalls_left: 2,
            stall_after_bytes: STREAM_CHUNK_BYTES + 1,
            written: Vec::new(),
        };

        copy_while_progressing(&mut body.as_slice(), &mut writer, 10)
            .expect("resumes and completes");

        assert_eq!(writer.written, body);
        assert_eq!(writer.stalls_left, 0, "the stall never fired");
    }

    #[test]
    fn a_reader_that_never_resumes_is_abandoned() {
        // The other half: the handler thread and its file handle must not be
        // parked forever by a peer that takes nothing at all.
        let mut writer = StallingWriter {
            stalls_left: u32::MAX,
            stall_after_bytes: 0,
            written: Vec::new(),
        };

        let error = write_while_progressing(&mut writer, b"video bytes", 4)
            .expect_err("gives up after the idle budget");
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert!(writer.written.is_empty());
    }

    #[test]
    fn a_partial_write_resets_the_idle_budget() {
        // Progress is the signal, not elapsed time: a slow-but-moving client
        // must never be cut off, however long the transfer takes.
        struct DripWriter {
            written: Vec<u8>,
            stall_next: bool,
        }
        impl Write for DripWriter {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.stall_next = !self.stall_next;
                if self.stall_next {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "receive window full",
                    ));
                }
                self.written.push(buf[0]);
                Ok(1)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let mut writer = DripWriter {
            written: Vec::new(),
            stall_next: false,
        };
        // Budget of 2 would be exhausted by the alternating stalls if a byte
        // moving did not reset it.
        write_while_progressing(&mut writer, b"abcdefghij", 2).expect("drip-feeds to completion");
        assert_eq!(writer.written, b"abcdefghij");
    }

    fn parse(head: &str) -> Request {
        Request::parse(head.as_bytes()).expect("request should parse")
    }

    #[test]
    fn parses_the_request_line_and_headers() {
        let request =
            parse("GET /seg1.ts?token=abc HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-99\r\n");
        assert_eq!(request.method, "GET");
        assert_eq!(request.target, "/seg1.ts?token=abc");
        assert_eq!(request.path(), "seg1.ts");
        assert_eq!(request.header("range"), Some("bytes=0-99"));
        // Header lookup is case-insensitive on the wire name.
        assert_eq!(request.header("host"), Some("127.0.0.1"));
    }

    #[test]
    fn reads_query_parameters_without_decoding_them() {
        // The HLS proxy hands a whole percent-encoded URL through this and
        // decodes it itself; decoding here would corrupt segment URLs whose
        // sub-delimiters the CDN expects verbatim.
        let request =
            parse("GET /proxy_playlist.m3u8?token=t&remote_url=https%3A%2F%2Fa.b%2Fc HTTP/1.1\r\n");
        assert_eq!(request.query_param("token"), Some("t"));
        assert_eq!(
            request.query_param("remote_url"),
            Some("https%3A%2F%2Fa.b%2Fc")
        );
        assert_eq!(request.query_param("missing"), None);
    }

    #[test]
    fn token_is_mandatory() {
        let request = parse("GET /seg1.ts?token=abc HTTP/1.1\r\n");
        assert!(request.token_matches(Some("abc")));
        assert!(!request.token_matches(Some("wrong")));
        // No token configured: refuse rather than serve openly.
        assert!(!request.token_matches(None));
        assert!(!request.token_matches(Some("")));

        let untokened = parse("GET /seg1.ts HTTP/1.1\r\n");
        assert!(!untokened.token_matches(Some("abc")));
    }

    #[test]
    fn detects_the_end_of_a_head_across_reads() {
        // The regression this pins: both servers used to assume one `read()`
        // delivered the whole request, which TCP does not promise.
        assert_eq!(find_head_end(b"GET / HTTP/1.1\r\nHost: x\r\n"), None);
        assert_eq!(
            find_head_end(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n"),
            Some(27)
        );
        assert_eq!(find_head_end(b"GET / HTTP/1.1\nHost: x\n\n"), Some(24));
    }

    #[test]
    fn preflight_is_recognised_by_method() {
        assert!(parse("OPTIONS /seg1.ts HTTP/1.1\r\n").is_preflight());
        assert!(!parse("GET /seg1.ts HTTP/1.1\r\n").is_preflight());
    }

    #[test]
    fn parses_range_headers() {
        assert_eq!(parse_range_header("bytes=0-100", 1000), Some((0, 100)));
        assert_eq!(parse_range_header("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range_header("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range_header("bytes=100-50", 1000), None);
        assert_eq!(parse_range_header("bytes=0-1000", 1000), None);
        assert_eq!(parse_range_header("bytes=abc-100", 1000), None);
        assert_eq!(parse_range_header("notrange", 1000), None);
        // Suffix and multi-part ranges are not supported; `None` makes the
        // caller answer 200 with the whole file, which RFC 9110 allows.
        assert_eq!(parse_range_header("bytes=-500", 1000), None);
        assert_eq!(parse_range_header("bytes=0-10,20-30", 1000), None);
    }

    /// A reader that hands out one byte per call, sleeping first — a client
    /// trickling its request head to hold a handler thread.
    struct Trickle {
        body: &'static [u8],
        at: usize,
        delay: Duration,
    }

    impl Read for Trickle {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            std::thread::sleep(self.delay);
            if self.at >= self.body.len() || buf.is_empty() {
                return Ok(0);
            }
            buf[0] = self.body[self.at];
            self.at += 1;
            Ok(1)
        }
    }

    #[test]
    fn a_head_that_arrives_in_time_is_read_whole() {
        let head = read_head(
            &b"GET /a HTTP/1.1\r\nHost: x\r\n\r\nleftover"[..],
            Duration::from_secs(5),
            |_| {},
        )
        .expect("complete head");
        assert_eq!(head, b"GET /a HTTP/1.1\r\nHost: x\r\n\r\n");
    }

    #[test]
    fn a_trickled_head_is_abandoned_at_the_deadline_not_per_read() {
        // Every single read finishes well inside the budget; together they
        // would take ~1.6 s. The budget is for the whole head.
        let trickle = Trickle {
            body: b"GET /a HTTP/1.1\r\nHost: x\r\n\r\n",
            at: 0,
            delay: Duration::from_millis(50),
        };
        let started = Instant::now();
        let mut timeouts = Vec::new();
        let head = read_head(trickle, Duration::from_millis(300), |t| timeouts.push(t));
        assert!(head.is_none(), "a head that outlasts the budget is dropped");
        assert!(started.elapsed() < Duration::from_millis(800));
        assert!(
            timeouts.windows(2).all(|pair| pair[1] <= pair[0]),
            "each read may only block for what is left of the budget"
        );
    }

    #[test]
    fn connection_slots_are_capped_and_given_back() {
        let active = Arc::new(AtomicUsize::new(0));
        let held: Vec<_> = (0..MAX_CONCURRENT_CONNECTIONS)
            .map(|_| ConnectionSlot::claim(&active).expect("under the cap"))
            .collect();
        assert!(ConnectionSlot::claim(&active).is_none(), "the cap holds");
        drop(held);
        assert_eq!(active.load(Ordering::SeqCst), 0);
        assert!(ConnectionSlot::claim(&active).is_some());
    }

    #[test]
    fn constant_time_comparison_agrees_with_equality() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
        assert!(!constant_time_eq(b"", b"a"));
    }

    #[test]
    fn resolves_content_types_case_insensitively() {
        const TABLE: &[(&str, &str)] = &[("mp4", "video/mp4"), ("ts", "video/mp2t")];
        assert_eq!(
            content_type_for(Path::new("a.MP4"), TABLE, "application/octet-stream"),
            "video/mp4"
        );
        assert_eq!(
            content_type_for(Path::new("a.ts"), TABLE, "application/octet-stream"),
            "video/mp2t"
        );
        assert_eq!(
            content_type_for(Path::new("a.zzz"), TABLE, "application/octet-stream"),
            "application/octet-stream"
        );
        assert_eq!(
            content_type_for(Path::new("noext"), TABLE, "application/octet-stream"),
            "application/octet-stream"
        );
    }
}
