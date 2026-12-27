# Changelog

All notable changes to Viska Brev are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.5.3] - 2026-12-27

### Changed

- Use DeepSeek V4.1 Flash 1214 for Ollama Cloud and OpenRouter by default. Keep custom models and the local-first setup.
- Require zero data retention on OpenRouter chat requests. A provider ID now locks routing to that provider without fallback.
- Disable reasoning on Ollama and OpenRouter. Retry once with minimal hidden reasoning if OpenRouter rejects that setting.
- Distinguish network, timeout, authentication, rate limit and quota errors in English and Swedish.

### Fixed

- The command suggested for a local Ollama adds its own drop-in file instead of replacing one you already have.
- Preserve the selected OpenRouter provider and verify credentials against the authenticated key endpoint.
- Reject malformed streams and truncated completions rather than offering partial text for replacement.
- Keep the suggestion available to copy if applying it fails.
- Bound connection tests and streaming requests, including stalled response bodies.
