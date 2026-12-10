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

const K_SHA256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut msg = Vec::with_capacity(data.len() + 72);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0x00);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K_SHA256[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k0 = [0u8; 64];
    if key.len() > 64 {
        k0[..32].copy_from_slice(&sha256(key));
    } else {
        k0[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(64 + data.len());
    for b in &k0 {
        inner.push(b ^ 0x36);
    }
    inner.extend_from_slice(data);
    let inner_hash = sha256(&inner);

    let mut outer = Vec::with_capacity(96);
    for b in &k0 {
        outer.push(b ^ 0x5c);
    }
    outer.extend_from_slice(&inner_hash);
    sha256(&outer)
}

fn derive_session_key_hkdf(shared_secret: &[u8; 32], init_salt: &[u8; 4], resp_salt: &[u8; 4]) -> [u8; 32] {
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
        let (init_salt, resp_salt) = if self.is_initiator {
            (&self.local_salt, &self.peer_salt)
        } else {
            (&self.peer_salt, &self.local_salt)
        };
        self.shared_key = Some(derive_session_key_hkdf(shared.as_bytes(), init_salt, resp_salt));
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
