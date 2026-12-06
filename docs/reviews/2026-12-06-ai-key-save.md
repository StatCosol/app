# AI key save investigation — 6 December 2026

## Findings
- The configuration form accepted any non-empty replacement-key field on every settings save, including a value populated unintentionally. The field was visibly populated during the earlier model change; its secret contents were not inspected.
- Backend updates encrypted the supplied string without validating its shape or checking it with OpenAI. The encryption/decryption regression preserves the complete key; no truncation was reproduced.
- The status banner described a stored decryptable key as connected without contacting the provider.
- Latest isolated live document check returned 401 invalid_api_key after a successful configuration PUT. This does not establish whether the submitted value was the intended key. One backend replica was active and updateConfig clears its client/config caches.

## Fix
- Explicit Replace API key control; no password field rendered by default and settings-only saves omit apiKey even if a value is populated.
- Validate replacement format and Chat Completions access using a fixed synthetic prompt with OpenAI before modifying stored configuration. Rejected or unavailable validation preserves the prior configuration.
- Do not return encrypted credentials from the update endpoint or log secret-bearing provider error messages/stacks.
- Label the stored-key state accurately instead of claiming a verified connection. Replacement validation uses a minimal Chat Completions request (up to 16 output tokens), which may incur a small API charge; it sends no business data and does not require Models Read permission.

## Validation
- All 136 AI backend tests pass, including encryption round-trip, settings-only preservation, malformed replacement rejection and provider rejection without persistence.
- Four frontend regressions pass in Chromium.
- Backend and frontend production builds pass (existing frontend size/Sass warnings).
- Live online/offline provider-backed acceptance remains pending deployment and a successful provider response. Existing test fixtures AUD-2026-018/019 are retained; no duplicates created.
- No actual business records, balances or FaceDesk data changed by this investigation.

## Review follow-up
- Replaced Models Read probe with the inference capability used by StatCo. Regression covers a key whose model-metadata permission is denied but Chat Completions succeeds, plus preservation on inference errors.
