//! MessagePack length-prefixed framing for the AI sidecar.

use crate::error::{AppError, AppResult};
use serde::{de::DeserializeOwned, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MAGIC: [u8; 2] = [0xAB, 0xCD];
const HEADER_LEN: usize = 6;
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_RESYNC_BYTES: usize = 64 * 1024;

pub async fn write_frame<W, T>(writer: &mut W, message: &T) -> AppResult<()>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    // `to_vec_named` writes structs as msgpack maps with field names —
    // required because the Python sidecar uses `message.get("op")` to
    // dispatch. Default `to_vec` encodes structs as positional arrays,
    // which Python sees as a list and crashes on (.get not available).
    let payload = rmp_serde::to_vec_named(message)
        .map_err(|e| AppError::SidecarProtocol(format!("MessagePack encode failed: {e}")))?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(AppError::SidecarProtocol(format!(
            "Sidecar frame too large: {} bytes",
            payload.len()
        )));
    }

    writer.write_all(&MAGIC).await?;
    writer
        .write_all(&(payload.len() as u32).to_le_bytes())
        .await?;
    writer.write_all(&payload).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn read_frame<R, T>(reader: &mut R) -> AppResult<T>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    read_until_magic(reader).await?;
    let mut len_buf = [0_u8; 4];
    reader.read_exact(&mut len_buf).await?;
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err(AppError::SidecarProtocol(format!(
            "Invalid sidecar frame length: {len}"
        )));
    }

    let mut payload = vec![0_u8; len];
    reader.read_exact(&mut payload).await?;
    rmp_serde::from_slice(&payload)
        .map_err(|e| AppError::SidecarProtocol(format!("MessagePack decode failed: {e}")))
}

async fn read_until_magic<R>(reader: &mut R) -> AppResult<()>
where
    R: AsyncRead + Unpin,
{
    let mut window = [0_u8; 2];
    reader.read_exact(&mut window[0..1]).await?;
    let mut skipped = 0_usize;

    loop {
        reader.read_exact(&mut window[1..2]).await?;
        if window == MAGIC {
            return Ok(());
        }
        skipped += 1;
        if skipped > MAX_RESYNC_BYTES {
            return Err(AppError::SidecarProtocol(format!(
                "Failed to resync sidecar stream after {MAX_RESYNC_BYTES} bytes"
            )));
        }
        window[0] = window[1];
    }
}

pub fn frame_header_len() -> usize {
    HEADER_LEN
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::protocol::{SidecarMessage, SIDECAR_PROTOCOL_VERSION};
    use tokio::io::duplex;

    #[tokio::test]
    async fn frame_round_trip() {
        let (mut client, mut server) = duplex(4096);
        let msg = SidecarMessage::Handshake {
            main_version: "0.1.0".into(),
            protocol_version: SIDECAR_PROTOCOL_VERSION.into(),
        };

        write_frame(&mut client, &msg).await.unwrap();
        let decoded: SidecarMessage = read_frame(&mut server).await.unwrap();
        assert_eq!(decoded, msg);
    }

    /// Confirms the camelCase rename on payload structs (TrackedFrame,
    /// SmoothedTrack, …) actually rejects snake_case wire keys. If this
    /// test ever fails, the wire-format mismatch shipped to Python doesn't
    /// matter; if it passes, every Python emit of those structs needs
    /// camelCase keys.
    #[test]
    fn camel_case_rename_rejects_snake_case_payload() {
        use serde::{Deserialize, Serialize};
        // Sender struct WITHOUT rename — emits snake_case (what Python does).
        #[derive(Serialize)]
        struct SnakeWire {
            frame_idx: u64,
            ts_ms: u64,
        }
        // Receiver struct WITH camelCase rename — mirrors TrackedFrame.
        #[derive(Debug, Deserialize)]
        #[serde(rename_all = "camelCase")]
        #[allow(dead_code)]
        struct CamelExpected {
            frame_idx: u64,
            ts_ms: u64,
        }
        let bytes = rmp_serde::to_vec_named(&SnakeWire {
            frame_idx: 5,
            ts_ms: 9,
        })
        .unwrap();
        let result: Result<CamelExpected, _> = rmp_serde::from_slice(&bytes);
        assert!(
            result.is_err(),
            "snake_case unexpectedly decoded into camelCase struct: {result:?}"
        );
    }

    #[tokio::test]
    async fn reader_resyncs_after_noise() {
        let (mut client, mut server) = duplex(4096);
        let msg = SidecarMessage::Bye;

        client.write_all(b"not-msgpack-noise").await.unwrap();
        write_frame(&mut client, &msg).await.unwrap();

        let decoded: SidecarMessage = read_frame(&mut server).await.unwrap();
        assert_eq!(decoded, msg);
    }
}
