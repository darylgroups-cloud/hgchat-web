use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Key, Nonce,
};
use core::slice;
use std::alloc::{alloc, dealloc, Layout};
use x25519_dalek::{PublicKey, StaticSecret};

const MAGIC_0: u8 = 0x48;
const MAGIC_1: u8 = 0x47;
const PROTO_VER: u8 = 0x01;
const HEADER_LEN: usize = 11;
const TAG_LEN: usize = 16;

pub const OP_HANDSHAKE: u8 = 0x01;
pub const OP_MSG_BIN: u8 = 0x02;
pub const OP_ACK: u8 = 0x03;
pub const OP_EPHEMERAL: u8 = 0x04;
pub const OP_STREAM_CHUNK: u8 = 0x05;

pub struct HgSession {
    secret: StaticSecret,
    public_key: [u8; 32],
    shared_key: Option<[u8; 32]>,
    local_salt: [u8; 4],
    peer_salt: [u8; 4],
    is_initiator: bool,
    tx_seq: u32,
    rx_max_seq: u32,
    rx_window: u64,
}

impl HgSession {
    pub fn new(seed: &[u8; 36], is_initiator: bool) -> Self {
        let mut sk_bytes = [0u8; 32];
        sk_bytes.copy_from_slice(&seed[0..32]);
        let mut local_salt = [0u8; 4];
        local_salt.copy_from_slice(&seed[32..36]);
        let secret = StaticSecret::from(sk_bytes);
        let public_key = PublicKey::from(&secret).to_bytes();
        Self {
            secret,
            public_key,
            shared_key: None,
            local_salt,
            peer_salt: [0u8; 4],
            is_initiator,
            tx_seq: 0,
            rx_max_seq: 0,
            rx_window: 0,
        }
    }

    pub fn build_handshake(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(HEADER_LEN + 36);
        out.extend_from_slice(&[MAGIC_0, MAGIC_1, PROTO_VER, OP_HANDSHAKE, 0x00]);
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(&36u16.to_be_bytes());
        out.extend_from_slice(&self.public_key);
        out.extend_from_slice(&self.local_salt);
        out
    }

    pub fn accept_handshake(&mut self, frame: &[u8]) -> Result<(), i32> {
        if frame.len() != HEADER_LEN + 36 { return Err(-1); }
        if frame[0] != MAGIC_0 || frame[1] != MAGIC_1 || frame[2] != PROTO_VER { return Err(-2); }
        if frame[3] != OP_HANDSHAKE { return Err(-3); }
        let mut peer_pub = [0u8; 32];
        peer_pub.copy_from_slice(&frame[11..43]);
        self.peer_salt.copy_from_slice(&frame[43..47]);
        let shared = self.secret.diffie_hellman(&PublicKey::from(peer_pub));
        self.shared_key = Some(*shared.as_bytes());
        self.rx_max_seq = 0;
        self.rx_window = 0;
        Ok(())
    }

    fn make_nonce(&self, outgoing: bool, seq_id: u32) -> [u8; 12] {
        let mut nonce = [0u8; 12];
        if outgoing {
            nonce[0..4].copy_from_slice(&self.local_salt);
            nonce[4] = if self.is_initiator { 0x01 } else { 0x02 };
        } else {
            nonce[0..4].copy_from_slice(&self.peer_salt);
            nonce[4] = if self.is_initiator { 0x02 } else { 0x01 };
        }
        nonce[8..12].copy_from_slice(&seq_id.to_be_bytes());
        nonce
    }

    fn check_replay(&mut self, seq: u32) -> bool {
        if seq == 0 { return false; }
        if self.rx_max_seq == 0 {
            self.rx_max_seq = seq;
            self.rx_window = 1;
            return true;
        }
        if seq > self.rx_max_seq {
            let shift = seq - self.rx_max_seq;
            self.rx_window = if shift >= 64 { 1 } else { (self.rx_window << shift) | 1 };
            self.rx_max_seq = seq;
            true
        } else {
            let diff = self.rx_max_seq - seq;
            if diff >= 64 { return false; }
            let mask = 1u64 << diff;
            if (self.rx_window & mask) != 0 { return false; }
            self.rx_window |= mask;
            true
        }
    }

    pub fn encrypt(&mut self, opcode: u8, flags: u8, plain: &[u8]) -> Result<Vec<u8>, i32> {
        let key = self.shared_key.ok_or(-10)?;
        let c_len = plain.len() + TAG_LEN;
        if c_len > u16::MAX as usize { return Err(-11); }
        if self.tx_seq == u32::MAX { return Err(-1); }
    self.tx_seq += 1;
        let seq = self.tx_seq;
        let mut hdr = [0u8; HEADER_LEN];
        hdr[0..5].copy_from_slice(&[MAGIC_0, MAGIC_1, PROTO_VER, opcode, flags]);
        hdr[5..9].copy_from_slice(&seq.to_be_bytes());
        hdr[9..11].copy_from_slice(&(c_len as u16).to_be_bytes());
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key));
        let ct = cipher.encrypt(
            Nonce::from_slice(&self.make_nonce(true, seq)),
            Payload { msg: plain, aad: &hdr },
        ).map_err(|_| -12)?;
        let mut out = Vec::with_capacity(HEADER_LEN + ct.len());
        out.extend_from_slice(&hdr);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    pub fn decrypt(&mut self, frame: &[u8]) -> Result<(u8, u8, u32, Vec<u8>), i32> {
        let key = self.shared_key.ok_or(-20)?;
        if frame.len() < HEADER_LEN + TAG_LEN { return Err(-21); }
        if frame[0] != MAGIC_0 || frame[1] != MAGIC_1 || frame[2] != PROTO_VER { return Err(-22); }
        let (op, flags) = (frame[3], frame[4]);
        let seq = u32::from_be_bytes([frame[5], frame[6], frame[7], frame[8]]);
        let d_len = u16::from_be_bytes([frame[9], frame[10]]) as usize;
        if frame.len() != HEADER_LEN + d_len { return Err(-23); }
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key));
        let plain = cipher.decrypt(
            Nonce::from_slice(&self.make_nonce(false, seq)),
            Payload { msg: &frame[HEADER_LEN..], aad: &frame[0..HEADER_LEN] },
        ).map_err(|_| -24)?;
        if !self.check_replay(seq) { return Err(-25); }
        Ok((op, flags, seq, plain))
    }
}

#[no_mangle]
pub unsafe extern "C" fn hg_alloc(len: usize) -> *mut u8 {
    alloc(Layout::from_size_align(len.max(1), 8).unwrap())
}

#[no_mangle]
pub unsafe extern "C" fn hg_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        dealloc(ptr, Layout::from_size_align(len.max(1), 8).unwrap());
    }
}

#[no_mangle]
pub unsafe extern "C" fn hg_session_new(seed_ptr: *const u8, is_init: u8) -> *mut HgSession {
    let seed: &[u8; 36] = &*(seed_ptr as *const [u8; 36]);
    Box::into_raw(Box::new(HgSession::new(seed, is_init != 0)))
}

#[no_mangle]
pub unsafe extern "C" fn hg_session_free(sess: *mut HgSession) {
    if !sess.is_null() { drop(Box::from_raw(sess)); }
}

#[no_mangle]
pub unsafe extern "C" fn hg_handshake_hello(sess: *mut HgSession, out_ptr: *mut u8) -> usize {
    let hello = (*sess).build_handshake();
    slice::from_raw_parts_mut(out_ptr, hello.len()).copy_from_slice(&hello);
    hello.len()
}

#[no_mangle]
pub unsafe extern "C" fn hg_handshake_accept(sess: *mut HgSession, ptr: *const u8, len: usize) -> i32 {
    match (*sess).accept_handshake(slice::from_raw_parts(ptr, len)) {
        Ok(()) => 0,
        Err(e) => e,
    }
}

#[no_mangle]
pub unsafe extern "C" fn hg_encrypt(
    sess: *mut HgSession, op: u8, flags: u8,
    p_ptr: *const u8, p_len: usize, out_ptr: *mut u8, out_cap: usize,
) -> i32 {
    match (*sess).encrypt(op, flags, slice::from_raw_parts(p_ptr, p_len)) {
        Ok(frame) if frame.len() <= out_cap => {
            slice::from_raw_parts_mut(out_ptr, frame.len()).copy_from_slice(&frame);
            frame.len() as i32
        }
        Ok(_) => -13,
        Err(e) => e,
    }
}

#[no_mangle]
pub unsafe extern "C" fn hg_decrypt(
    sess: *mut HgSession, f_ptr: *const u8, f_len: usize,
    meta_ptr: *mut u8, p_ptr: *mut u8, p_cap: usize,
) -> i32 {
    match (*sess).decrypt(slice::from_raw_parts(f_ptr, f_len)) {
        Ok((op, flags, seq, plain)) if plain.len() <= p_cap => {
            let meta = slice::from_raw_parts_mut(meta_ptr, 6);
            meta[0] = op;
            meta[1] = flags;
            meta[2..6].copy_from_slice(&seq.to_be_bytes());
            slice::from_raw_parts_mut(p_ptr, plain.len()).copy_from_slice(&plain);
            plain.len() as i32
        }
        Ok(_) => -26,
        Err(e) => e,
    }
}
