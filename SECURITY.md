# Security

Report security issues privately (GitHub Security Advisories or maintainer contact) rather than in public issues.

- Never commit `.env`, tokens, API keys, or credential exports.
- After clone: run `./scripts/setup-local-env.sh` (creates `.env` from `.env.example` and fills local secrets). If you already copied `.env.example` to `.env`, the same script fills any remaining `REPLACE_ME` placeholders.