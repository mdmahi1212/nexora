# LinkBridge security

| Threat | Defense |
|---|---|
| Eavesdropping on the LAN | TLS 1.3 on every peer link (8768); QUIC is also TLS 1.3. A plaintext HELLO gets no protocol reply (tested). |
| Impersonating a paired computer | The certificate hash is pinned, plus Ed25519 mutual auth over both nonces and the certificate hash. A device id is derived from its key. |
| Replay | Single-use handshake nonces; discovery `seq` and `ts` checks; relay records use strictly increasing counters. |
| Spoofed discovery | Every UDP packet is signed. Packets with a bad signature, a key that doesn't match a trusted device, a stale `ts`, an old `seq`, or from a blocked device are dropped. |
| Man-in-the-middle at pairing | A 6-digit SAS from both fingerprints (compare on both screens), or a one-time code exchanged out of band. |
| Malicious relay | End-to-end X25519 + Ed25519 + ChaCha20-Poly1305: the relay sees only ciphertext (test `test_selfhosted_relay_e2e_only_ciphertext`). Ephemeral keys give forward secrecy for relayed sessions. |
| Signaling abuse | The DO requires a device-key signature on a fresh challenge **and** both devices' signed trust statements before it forwards anything. It stores nothing long-lived (10-minute alarm). |
| Web pages attacking the local API | `/api/linkbridge/*` accepts loopback clients only, checks the Host allowlist (DNS rebinding) and the Origin allowlist, and needs a per-start `X-LinkBridge-Token` (CSRF). |
| Path traversal | Incoming `rel_path` is rejected if it is absolute, has a drive letter or `..`. UI paths must resolve inside the configured roots. Incoming files need approval unless auto-accept is on for that peer. |
| Key theft | `device.key` is owner-only: `icacls` on Windows, `chmod 600` elsewhere. Keys, tokens and message content are never logged; the audit log stores only metadata. |
| Lost or compromised device | Revoke removes trust and closes links. Block also ignores its discovery packets. "Regenerate identity" makes a new key and un-pairs everyone. |

Not claimed:
* There is no post-compromise protection for TLS sessions beyond what TLS 1.3 provides.
* The Worker relay's daily cap protects free-tier quotas; it is not a DoS defense.
* No third-party audit has been done.
