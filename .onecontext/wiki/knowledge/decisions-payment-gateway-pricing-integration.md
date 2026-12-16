---
id: "project:onecontext-8a8aa5:knowledge:decisions-payment-gateway-pricing-integration"
slug: "decisions-payment-gateway-pricing-integration"
title: "Decisions: Payment gateway pricing integration"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Decisions: Payment gateway pricing integration"
  - "I think currently it does not have payment gateway integration"
domains: []
tools: []
anchors: []
evidence:
  - "raw/traces/event-066e05530c847686e57916b7.json"
tags:
  - "auto-captured"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-16T14:48:09.117Z"
---

# Decisions: Payment gateway pricing integration

Decisions recorded while compacting a session (auto-captured draft).

- I chose Dodo Payments, which accepts individual sellers in India who verify with their own government ID.
- License keys `oc_test_`/`oc_live_` plus 32 base62 characters; the server stores only the SHA-256.
- `web/api/_lib/store.mjs`:
- Schema tables: oc_accounts, oc_members, oc_devices, oc_claims, oc_invites, oc_vaults, oc_vault_grants, oc_vault_keys, oc_objects (with sequence `oc_object_seq`), oc_savings_days, oc_webhook_events, oc_tickets, oc_audit.
- Helpers: `withDb(url, fn)` (creates the schema once per process), `tx`, `audit`, `memberByKey`, `randomId`, `newLicenseKey`, `sha256hex`.
- Constants and file: `DEFAULT_API='https://onecontext.wecre8agency.com/api/v1'`; key stored in `~/.onecontext/license.json` (mode 0600).

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
