# Before Any Live Use: Compliance Checklist

The MVP runs on synthetic data. **Live Bluesky mode must not be enabled** (`LIVE_SOURCE_ENABLED`, `LIVE_SOURCE_APPROVAL_REF`) until every item below is signed off. This is an engineering checklist, not legal advice. Each item needs an owner in AMANET's legal or compliance function.

## Legal basis and data protection (Kosovo Law No. 06/L-082; GDPR where applicable)
- [ ] **Applicability analysis.** Kosovo LPPD always applies to AMANET. Confirm whether the GDPR also applies: processing posts from people in the EU may count as "monitoring of behaviour" (GDPR Art. 3(2)(b)). Check whether the 2019 law has been amended or replaced since.
- [ ] **Data Protection Impact Assessment (DPIA).** Covers profiling, special-category risk and a novel technology.
- [ ] **Legitimate-interest assessment (LIA).** Covers purpose, necessity and balancing against people's reasonable expectations when they post publicly.
- [ ] **Transparency.** People whose data is obtained from a third-party source must be informed (the GDPR Art. 14 analogue). Decide when and how, for example a public privacy notice plus disclosure at first contact.
- [ ] **Direct-marketing rules.** Confirm what the right to object requires (absolute in the GDPR), and which channel and consent rules apply to any outreach.
- [ ] **Retention periods** approved by the DPO (defaults: 14 days eligible, 3 days hold, 90 days suppression hashes).
- [ ] **Data-subject request process.** A named contact, an intake channel, and use of the erasure tool in Settings → Privacy.
- [ ] **AI processor.** A data processing agreement with the LLM vendor, an international transfer assessment, and the vendor's retention or zero-retention terms confirmed in writing.
- [ ] **Registration or notification** with the Information and Privacy Agency (AIP), if required.

## Platform
- [ ] **Written clarification from Bluesky** that this use (commercial social listening for human review, no automated interaction) is acceptable. The published Terms and Developer Guidelines do not address it.
- [ ] Developer Guidelines duties: a public contact email, a process for reports and violations with records kept, and a deletion-request process.
- [ ] A dedicated, clearly identified AMANET Bluesky account using an **app password** (or OAuth). Never a personal account.
- [ ] Decide whether to also respect the `app.bsky.actor.contentVisibilityDeclaration` record (Sept 2026 guidance). This needs verification of its read path before implementation.

## Insurance regulation and brand
- [ ] Message templates reviewed against insurance-distribution and advertising rules (Central Bank of Kosovo supervision) and AMANET brand guidelines.
- [ ] Decide which channel, if any, may carry outreach. Bluesky DMs, replies and mentions are **not** to be used for unsolicited contact.

## Operations and security
- [ ] Supabase project in an approved region. RLS policies applied. Service-role key in a secret manager.
- [ ] `AUTH_MODE=supabase`, `STORE=supabase`, `NODE_ENV=production`. Demo accounts are refused automatically.
- [ ] `purge_expired()` scheduled (pg_cron) in addition to the API's hourly purge.
- [ ] Classification evaluation re-run with the production model (`npm run eval` with `AI_PROVIDER=openai`). Sensitive recall must stay at 100%.
- [ ] Suggestion evaluation re-run with the production model (`npm run eval:drafts -- --posts=21 --min-ai=0.9`). "non-compliant final" must stay 0.
- [ ] **Before `OUTBOUND_MODE=live`:** written sign-off on replying publicly to people found by search (legal basis, platform rules, disclosure that the account belongs to an insurer), a named owner for the account, and a decision on `OUTBOUND_MAX_PER_HOUR`. Note: erasing an author deletes stored data, but replies already posted must be deleted with "Delete reply" first.
- [ ] Security review and penetration test of the API.
- [ ] Reviewer training: approval does not mean permission to contact anyone, and sensitive content found in HOLD items must be dismissed.
