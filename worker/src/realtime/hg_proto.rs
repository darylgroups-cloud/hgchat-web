use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Key, Nonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k0 = [0u8; 64];
    if key.len() > 64 {
        let digest = Sha256::digest(key);
        k0[..32].copy_from_slice(&digest);
    } else {
        k0[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(64 + data.len());
    for b in &k0 {
        inner.push(b ^ 0x36);
    }
    inner.extend_from_slice(data);
    let inner_hash = Sha256::digest(&inner);

    let mut outer = Vec::with_capacity(96);
    for b in &k0 {
        outer.push(b ^ 0x5c);
    }
    outer.extend_from_slice(&inner_hash);
    let out_digest = Sha256::digest(&outer);
    let mut out = [0u8; 32];
    out.copy_from_slice(&out_digest);
    out
}

fn derive_session_key_hkdf(
    shared_secret: &[u8; 32],
    init_salt: &[u8; 4],
    resp_salt: &[u8; 4],
) -> [u8; 32] {
    let mut salt = [0u8; 20];
    salt[0..12].copy_from_slice(b"hg-proto-v1:");
    salt[12..16].copy_from_slice(init_salt);
    salt[16..20].copy_from_slice(resp_salt);
    let prk = hmac_sha256(&salt, shared_secret);

    let info = b"chacha20poly1305-session-key";
    let mut expand_msg = Vec::with_capacity(info.len() + 1);
    expand_msg.extend_from_slice(info);
    expand_msg.push(0x01);
    hmac_sha256(&prk, &expand_msg)
}

pub const MAGIC: [u8; 3] = [0x48, 0x47, 0x01];
pub const HEADER_LEN: usize = 11;
pub const TAG_LEN: usize = 16;

pub const OP_HANDSHAKE: u8 = 0x01;
pub const OP_MSG_BIN: u8 = 0x02;
pub const OP_ACK: u8 = 0x03;
pub const OP_EPHEMERAL: u8 = 0x04;
pub const OP_STREAM_CHUNK: u8 = 0x05;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HgCryptoState {
    pub secret_key: [u8; 32],
    pub public_key: [u8; 32],
    pub shared_key: Option<[u8; 32]>,
    pub local_salt: [u8; 4],
    pub peer_salt: [u8; 4],
    pub tx_seq: u32,
    pub rx_max_seq: u32,
    pub rx_window: u64,
}

impl HgCryptoState {
    pub fn new_responder() -> Self {
        let mut seed = [0u8; 36];
        let _ = getrandom::getrandom(&mut seed);
        let mut sk = [0u8; 32];
        sk.copy_from_slice(&seed[0..32]);
        let mut local_salt = [0u8; 4];
        local_salt.copy_from_slice(&seed[32..36]);
        let secret = StaticSecret::from(sk);
        let public_key = PublicKey::from(&secret).to_bytes();
        Self {
            secret_key: sk,
            public_key,
            shared_key: None,
            local_salt,
            peer_salt: [0u8; 4],
            tx_seq: 0,
            rx_max_seq: 0,
            rx_window: 0,
        }
    }

    pub fn is_ready(&self) -> bool {
        self.shared_key.is_some()
    }

    pub fn accept_and_reply_handshake(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        if frame.len() != HEADER_LEN + 36 || frame[0..3] != MAGIC || frame[3] != OP_HANDSHAKE {
            return None;
        }
        let mut peer_pub = [0u8; 32];
        peer_pub.copy_from_slice(&frame[11..43]);
        self.peer_salt.copy_from_slice(&frame[43..47]);
        let secret = StaticSecret::from(self.secret_key);
        let shared = secret.diffie_hellman(&PublicKey::from(peer_pub));
        self.shared_key = Some(derive_session_key_hkdf(
            shared.as_bytes(),
            &self.peer_salt,
            &self.local_salt,
        ));
        self.rx_max_seq = 0;
        self.rx_window = 0;

        let mut out = Vec::with_capacity(HEADER_LEN + 36);
        out.extend_from_slice(&MAGIC);
        out.extend_from_slice(&[OP_HANDSHAKE, 0x00]);
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(&36u16.to_be_bytes());
        out.extend_from_slice(&self.public_key);
        out.extend_from_slice(&self.local_salt);
        Some(out)
    }

    fn nonce(&self, outgoing: bool, seq: u32) -> [u8; 12] {
        let mut n = [0u8; 12];
        if outgoing {
            n[0..4].copy_from_slice(&self.local_salt);
            n[4] = 0x02;
        } else {
            n[0..4].copy_from_slice(&self.peer_salt);
            n[4] = 0x01;
        }
        n[8..12].copy_from_slice(&seq.to_be_bytes());
        n
    }

    fn check_replay(&mut self, seq: u32) -> bool {
        if seq == 0 {
            return false;
        }
        if self.rx_max_seq == 0 {
            self.rx_max_seq = seq;
            self.rx_window = 1;
            return true;
        }
        if seq > self.rx_max_seq {
            let shift = seq - self.rx_max_seq;
            self.rx_window = if shift >= 64 {
                1
            } else {
                (self.rx_window << shift) | 1
            };
            self.rx_max_seq = seq;
            true
        } else {
            let diff = self.rx_max_seq - seq;
            if diff >= 64 {
                return false;
            }
            let mask = 1u64 << diff;
            if (self.rx_window & mask) != 0 {
                return false;
            }
            self.rx_window |= mask;
            true
        }
    }

    pub fn encrypt(&mut self, opcode: u8, flags: u8, plain: &[u8]) -> Option<Vec<u8>> {
        let key = self.shared_key?;
        let c_len = plain.len() + TAG_LEN;
        if c_len > u16::MAX as usize {
            return None;
        }
        if self.tx_seq == u32::MAX {
            return None;
        }
        self.tx_seq += 1;
        let seq = self.tx_seq;
        let mut hdr = [0u8; HEADER_LEN];
        hdr[0..3].copy_from_slice(&MAGIC);
        hdr[3] = opcode;
        hdr[4] = flags;
        hdr[5..9].copy_from_slice(&seq.to_be_bytes());
        hdr[9..11].copy_from_slice(&(c_len as u16).to_be_bytes());
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&self.nonce(true, seq)),
                Payload {
                    msg: plain,
                    aad: &hdr,
                },
            )
            .ok()?;
        let mut out = Vec::with_capacity(HEADER_LEN + ct.len());
        out.extend_from_slice(&hdr);
        out.extend_from_slice(&ct);
        Some(out)
    }

    pub fn decrypt(&mut self, frame: &[u8]) -> Option<(u8, Vec<u8>)> {
        let key = self.shared_key?;
        if frame.len() < HEADER_LEN + TAG_LEN || frame[0..3] != MAGIC {
            return None;
        }
        let op = frame[3];
        let seq = u32::from_be_bytes([frame[5], frame[6], frame[7], frame[8]]);
        let d_len = u16::from_be_bytes([frame[9], frame[10]]) as usize;
        if frame.len() != HEADER_LEN + d_len {
            return None;
        }
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key));
        let plain = cipher
            .decrypt(
                Nonce::from_slice(&self.nonce(false, seq)),
                Payload {
                    msg: &frame[HEADER_LEN..],
                    aad: &frame[0..HEADER_LEN],
                },
            )
            .ok()?;
        if !self.check_replay(seq) {
            return None;
        }
        Some((op, plain))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_initiator_handshake(init_sk: [u8; 32], init_salt: [u8; 4]) -> (StaticSecret, Vec<u8>) {
        let secret = StaticSecret::from(init_sk);
        let pub_bytes = PublicKey::from(&secret).to_bytes();
        let mut frame = Vec::with_capacity(HEADER_LEN + 36);
        frame.extend_from_slice(&MAGIC);
        frame.extend_from_slice(&[OP_HANDSHAKE, 0x00]);
        frame.extend_from_slice(&0u32.to_be_bytes());
        frame.extend_from_slice(&36u16.to_be_bytes());
        frame.extend_from_slice(&pub_bytes);
        frame.extend_from_slice(&init_salt);
        (secret, frame)
    }

    fn encrypt_from_initiator(
        session_key: &[u8; 32],
        init_salt: &[u8; 4],
        opcode: u8,
        seq: u32,
        plain: &[u8],
    ) -> Vec<u8> {
        let c_len = (plain.len() + TAG_LEN) as u16;
        let mut hdr = [0u8; HEADER_LEN];
        hdr[0..3].copy_from_slice(&MAGIC);
        hdr[3] = opcode;
        hdr[4] = 0;
        hdr[5..9].copy_from_slice(&seq.to_be_bytes());
        hdr[9..11].copy_from_slice(&c_len.to_be_bytes());
        let mut nonce = [0u8; 12];
        nonce[0..4].copy_from_slice(init_salt);
        nonce[4] = 0x01;
        nonce[8..12].copy_from_slice(&seq.to_be_bytes());
        let cipher = ChaCha20Poly1305::new(Key::from_slice(session_key));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plain,
                    aad: &hdr,
                },
            )
            .expect("encrypt ok");
        let mut out = Vec::with_capacity(HEADER_LEN + ct.len());
        out.extend_from_slice(&hdr);
        out.extend_from_slice(&ct);
        out
    }

    #[test]
    fn handshake_roundtrip_and_replay_guard() {
        let mut responder = HgCryptoState::new_responder();
        assert!(!responder.is_ready());

        let init_salt = [0x11, 0x22, 0x33, 0x44];
        let (init_secret, init_frame) = build_initiator_handshake([0x42; 32], init_salt);
        let reply = responder
            .accept_and_reply_handshake(&init_frame)
            .expect("valid handshake");
        assert!(responder.is_ready());
        assert_eq!(reply.len(), HEADER_LEN + 36);

        let mut resp_pub = [0u8; 32];
        resp_pub.copy_from_slice(&reply[11..43]);
        let mut resp_salt = [0u8; 4];
        resp_salt.copy_from_slice(&reply[43..47]);
        let shared = init_secret.diffie_hellman(&PublicKey::from(resp_pub));
        let session_key = derive_session_key_hkdf(shared.as_bytes(), &init_salt, &resp_salt);

        let f1 = encrypt_from_initiator(&session_key, &init_salt, OP_MSG_BIN, 1, b"hello hg-proto");
        let (op1, pt1) = responder.decrypt(&f1).expect("decrypt seq 1");
        assert_eq!(op1, OP_MSG_BIN);
        assert_eq!(pt1, b"hello hg-proto");

        assert!(responder.decrypt(&f1).is_none(), "replay must be rejected");

        let mut tampered =
            encrypt_from_initiator(&session_key, &init_salt, OP_MSG_BIN, 2, b"secret");
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        assert!(
            responder.decrypt(&tampered).is_none(),
            "tampered frame must fail"
        );

        let server_frame = responder
            .encrypt(OP_ACK, 0, b"ack-ok")
            .expect("server encrypt");
        let mut s_nonce = [0u8; 12];
        s_nonce[0..4].copy_from_slice(&resp_salt);
        s_nonce[4] = 0x02;
        s_nonce[8..12].copy_from_slice(&1u32.to_be_bytes());
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&session_key));
        let dec = cipher
            .decrypt(
                Nonce::from_slice(&s_nonce),
                Payload {
                    msg: &server_frame[HEADER_LEN..],
                    aad: &server_frame[0..HEADER_LEN],
                },
            )
            .expect("client decrypt server frame");
        assert_eq!(dec, b"ack-ok");
    }
}
