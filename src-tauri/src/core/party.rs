//! Party Chat (beta): the launcher's end of the voice link to the Orbit relay.
//!
//! The webview records and plays the audio and does the Opus encoding with WebCodecs; this side only seals
//! each 20 ms frame with AES-256-GCM, sends it to the relay over UDP, and opens what the relay passes on
//! from the rest of the party (emitted to the webview as `party-voice`). The packet format is Party Chat's
//! server's (orbit-party-server `PartyChat`, and Orbit Client's `VoiceLink`):
//!
//! ```text
//! client -> relay  [0x01][slot:u32][nonce:12][sealed]     aad = first 5 bytes
//! relay -> client  [0x02][speaker slot:u32][nonce:12][sealed]
//! sealed plaintext: 0 = keepalive [time ms:u64], 1 = audio [seq:u16][opus frame],
//!                   2 = address check [token:16] (relay -> client from slot 0; the client sends it back)
//! nonce = 4 random bytes per connection + a u64 counter that keeps going up.
//! ```

use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::{Aead, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::net::UdpSocket;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

use crate::error::{LauncherError, Result};

const KEEPALIVE: Duration = Duration::from_secs(2);

/// One frame from a party member, for the webview to decode and play.
#[derive(Clone, Serialize)]
pub struct VoiceFrame {
    pub slot: u32,
    pub seq: u16,
    pub data: Vec<u8>,
}

struct Link {
    socket: Arc<UdpSocket>,
    cipher: Aes256Gcm,
    slot: u32,
    prefix: u32,
    counter: AtomicU64,
}

impl Link {
    async fn send(&self, plain: &[u8]) -> Result<()> {
        let mut head = [0u8; 17];
        head[0] = 1;
        head[1..5].copy_from_slice(&self.slot.to_be_bytes());
        head[5..9].copy_from_slice(&self.prefix.to_be_bytes());
        let counter = self.counter.fetch_add(1, Ordering::SeqCst) + 1;
        head[9..17].copy_from_slice(&counter.to_be_bytes());
        let sealed = self
            .cipher
            .encrypt(Nonce::from_slice(&head[5..17]), Payload { msg: plain, aad: &head[..5] })
            .map_err(|_| LauncherError::msg("Couldn't seal a voice packet"))?;
        let mut packet = Vec::with_capacity(17 + sealed.len());
        packet.extend_from_slice(&head);
        packet.extend_from_slice(&sealed);
        self.socket.send(&packet).await.map_err(|e| LauncherError::msg(format!("Voice send failed: {e}")))?;
        Ok(())
    }

    async fn keepalive(&self) -> Result<()> {
        let mut plain = [0u8; 9];
        let now = chrono::Utc::now().timestamp_millis() as u64;
        plain[1..].copy_from_slice(&now.to_be_bytes());
        self.send(&plain).await
    }

    /// Opens a packet from the relay: the speaker's slot and the plaintext, or None if it isn't valid for us.
    fn open(&self, packet: &[u8]) -> Option<(u32, Vec<u8>)> {
        if packet.len() < 17 + 16 || packet[0] != 2 {
            return None;
        }
        let speaker = u32::from_be_bytes(packet[1..5].try_into().ok()?);
        let plain = self
            .cipher
            .decrypt(Nonce::from_slice(&packet[5..17]), Payload { msg: &packet[17..], aad: &packet[..5] })
            .ok()?;
        Some((speaker, plain))
    }
}

fn is_address_check(speaker: u32, plain: &[u8]) -> bool {
    speaker == 0 && plain.len() == 17 && plain[0] == 2
}

/// The voice connection while in a party. Lives in `AppState`.
#[derive(Default)]
pub struct PartyVoice {
    inner: Mutex<Option<(Arc<Link>, Vec<JoinHandle<()>>)>>,
}

impl PartyVoice {
    pub async fn start(&self, app: AppHandle, host: &str, port: u16, slot: u32, key: &[u8]) -> Result<()> {
        self.stop().await;
        if key.len() != 32 {
            return Err(LauncherError::msg("Bad voice key"));
        }
        let relay: SocketAddr = tokio::net::lookup_host((host, port))
            .await
            .map_err(|e| LauncherError::msg(format!("Can't find the voice server: {e}")))?
            .next()
            .ok_or_else(|| LauncherError::msg("Can't find the voice server"))?;
        let bind = if relay.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
        let socket = UdpSocket::bind(bind).await.map_err(|e| LauncherError::msg(format!("Voice socket: {e}")))?;
        socket.connect(relay).await.map_err(|e| LauncherError::msg(format!("Voice socket: {e}")))?;
        let link = Arc::new(Link {
            socket: Arc::new(socket),
            cipher: Aes256Gcm::new_from_slice(key).map_err(|_| LauncherError::msg("Bad voice key"))?,
            slot,
            prefix: OsRng.next_u32(),
            counter: AtomicU64::new(0),
        });
        link.keepalive().await?;

        let keepalive = {
            let link = link.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(KEEPALIVE).await;
                    let _ = link.keepalive().await;
                }
            })
        };
        let receive = {
            let link = link.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 1500];
                loop {
                    let Ok(length) = link.socket.recv(&mut buffer).await else {
                        // ICMP "port unreachable" and the like: keep listening.
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    };
                    let Some((speaker, plain)) = link.open(&buffer[..length]) else { continue };
                    // The relay checks a new address before it sends voice there (so nobody can point
                    // it at someone else): kind 2 from slot 0, a 16-byte token, sent straight back.
                    if is_address_check(speaker, &plain) {
                        let _ = link.send(&plain).await;
                        continue;
                    }
                    if plain.len() < 4 || plain[0] != 1 {
                        continue;
                    }
                    let frame = VoiceFrame { slot: speaker, seq: u16::from_be_bytes([plain[1], plain[2]]), data: plain[3..].to_vec() };
                    let _ = app.emit("party-voice", frame);
                }
            })
        };
        *self.inner.lock().await = Some((link, vec![keepalive, receive]));
        Ok(())
    }

    pub async fn stop(&self) {
        if let Some((_, tasks)) = self.inner.lock().await.take() {
            for task in tasks {
                task.abort();
            }
        }
    }

    /// Sends one Opus frame of your voice.
    pub async fn send(&self, seq: u16, opus: &[u8]) -> Result<()> {
        if opus.is_empty() || opus.len() > 1275 {
            return Err(LauncherError::msg("Bad voice frame"));
        }
        let link = match self.inner.lock().await.as_ref() {
            Some((link, _)) => link.clone(),
            None => return Ok(()),
        };
        let mut plain = Vec::with_capacity(3 + opus.len());
        plain.push(1);
        plain.extend_from_slice(&seq.to_be_bytes());
        plain.extend_from_slice(opus);
        link.send(&plain).await
    }

    pub async fn connected(&self) -> bool {
        self.inner.lock().await.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(key: [u8; 32]) -> Link {
        let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.set_nonblocking(true).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let socket = rt.block_on(async { UdpSocket::from_std(socket).unwrap() });
        Link { socket: Arc::new(socket), cipher: Aes256Gcm::new_from_slice(&key).unwrap(), slot: 7, prefix: 1, counter: AtomicU64::new(0) }
    }

    /// Seals like the relay does, so `open` is checked against the server's format.
    fn relay_packet(key: [u8; 32], speaker: u32, plain: &[u8]) -> Vec<u8> {
        let mut head = [0u8; 17];
        head[0] = 2;
        head[1..5].copy_from_slice(&speaker.to_be_bytes());
        head[9..17].copy_from_slice(&5u64.to_be_bytes());
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let sealed = cipher.encrypt(Nonce::from_slice(&head[5..17]), Payload { msg: plain, aad: &head[..5] }).unwrap();
        [head.to_vec(), sealed].concat()
    }

    #[test]
    fn address_checks_are_told_from_voice() {
        let mut check = vec![2u8];
        check.extend_from_slice(&[7u8; 16]);
        assert!(is_address_check(0, &check));
        assert!(!is_address_check(3, &check), "only the relay (slot 0) checks addresses");
        assert!(!is_address_check(0, &check[..16]));
        assert!(!is_address_check(0, &[1, 0, 9, 0xAA]));
    }

    #[test]
    fn opens_relay_packets_sealed_for_us_only() {
        let key = [3u8; 32];
        let ours = link(key);
        let packet = relay_packet(key, 42, &[1, 0, 9, 0xAA, 0xBB]);
        assert_eq!(ours.open(&packet), Some((42, vec![1, 0, 9, 0xAA, 0xBB])));
        // Someone else's key, a changed header or a client->relay packet: refused.
        assert_eq!(link([4u8; 32]).open(&packet), None);
        let mut tampered = packet.clone();
        tampered[4] ^= 1;
        assert_eq!(ours.open(&tampered), None);
        let mut wrong_kind = packet;
        wrong_kind[0] = 1;
        assert_eq!(ours.open(&wrong_kind), None);
    }
}
