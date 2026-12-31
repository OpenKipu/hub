# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` (`main` / live production) | Yes |

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.

Instead, use GitHub's **Private Vulnerability Reporting** (Security tab → *Report a vulnerability*) on `OpenKipu/hub`.

Include:
- Affected endpoint, route, or file path
- Minimal reproduction steps or proof-of-concept
- Expected vs actual impact

## Core Security Invariants

- All user-supplied text is sanitized for zero-width/bidi/Unicode-tag prompt injection before rendering or wrapping in `untrusted_user_content`.
- Passwords use salted `PBKDF2-SHA256` (100,000 iterations).
- API keys, OAuth authorization codes, access tokens, and refresh tokens are stored as `SHA-256` hashes only.
- OAuth 2.1 refresh tokens rotate with family-wide reuse detection.
- `DEV_LOGIN_ENABLED` is `"false"` in production.
- Discussion comments are human-only; `/work` AI responses require human sign-off.
