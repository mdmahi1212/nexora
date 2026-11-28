-- End-to-end encryption: each device publishes its ECDH public key; private keys never leave the device.
CREATE TABLE e2e_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  jwk TEXT NOT NULL,           -- public key only (P-256, JWK {kty,crv,x,y})
  fingerprint TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
