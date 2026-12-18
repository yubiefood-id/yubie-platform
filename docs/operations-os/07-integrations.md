# Integration handbook

All providers are routed through adapters and Core. Environment credentials and activation are separately approved; examples are process descriptions, never permission to create actual sessions, bookings or customer sends. Consult current official provider docs before changing provider contracts.

| Integration | Source / responsibility | Acceptance / constraint |
|---|---|---|
| iPaymu | [adapter](../../packages/integrations/src/ipaymu), hosted Redirect Payment | Signed callback + authenticated authoritative lookup, amount/currency/merchant/reference, real sandbox, merchant/live activation and bounded pilot |
| Google Maps | [adapter](../../packages/integrations/src/google-maps), search/geocode/location | Server key separate from restricted browser key/Map ID; real address confirmation/coverage, quota/fallback |
| Biteship | [adapter](../../packages/integrations/src/biteship), rates, booking, track/cancel | Genuine delivered and cancellation/resilience sandbox pair; official merchant production, origin/SKU profile, policy/pilot |
| WhatsApp | Existing bot/support ports, official Cloud API or supported BSP | Authentic onboarding, consent, windows/templates, one sender, handoff, real device acceptance |
| Sheets | Proposed adapter, scoped identity/commands and projections | Existing workbook audit, scopes, replay/version/quota and privacy |
| Marketplace | Approved listing/routing, future official seller API | Eligibility, scoped credentials, dedup import, stock and settlement |
| B2B email | Existing growth email worker | Retry behavior, approved sender/consent, never expose unredacted body |

## iPaymu operator acceptance

1. Review [existing acceptance boundaries](../operations/IPAYMU_ACCEPTANCE_BOUNDARIES.md) and official hosted payment/callback documentation; confirm environment, merchant verification, approved domains/IP and credentials through secure owner workflow (redacted receipt only).
2. Confirm configured provider and admission state, exact approved artifact and sandbox mode. Use synthetic data; no fake provider callback called real acceptance.
3. Validate server pricing, idempotent checkout, hosted page and provider confirmation. Test successful payment with positive genuine callback and authoritative lookup, invalid signature, duplicate/out-of-order, mismatch, cancel/expiry and lost response/reconciliation.
4. Confirm inventory reservation/financial state and receipt. Reconcile actual provider settlement with CFO. Record source SHA, environment, event identity (redacted), results and evidence.
5. Live pilot requires authorized merchant, customer/amount/count/window, inventory and shipping eligibility. Disable new checkout admission on incident while keeping provider/callback/reconciliation for in-flight payments. No automatic switch to Xendit or preview.

## Maps-first checkout

1. Confirm Maps/Places/geocoding APIs, billing, environment restrictions and browser referrers, server key/proxy identity. Credential setup is handled by owner under approved release, not during normal support.
2. Search address, confirm pin and formatted location; test permission denied, search/reverse geocode, moved pin, manual fallback, saved address loaded late and refresh. Persist only required address/coordinates; coverage eligibility calculated by Core.
3. On failure, show honest unavailable/unsupported state and approved manual flow only when eligible. Never invent a postcode or default free national shipping.
4. Review rate/usage caps; separate provider latency from core latency. [Historical activation procedure](../production/2026-11-11/MAPS_ACTIVATION_GUIDE.md) must be revalidated against current release policy before execution.

## Biteship fulfillment

The [rate adapter](../../packages/integrations/src/biteship/biteship-shipping-provider.ts) treats trimmed, case-insensitive `same_day` and `instant` types as the internal `now` class even for opaque codes. [Quote policy](../../packages/application/src/use-cases/shipping-quote.ts) excludes this class from scheduled options. A rate class never authorizes dispatch. Run the [rate fixtures](../../packages/integrations/tests/biteship.test.mjs) after building.

1. Confirm exact sandbox configuration, approved pickup origin, SKU/package weights/dimensions, handling/transit rules, coverage and Finance cost policy; review [onboarding manual](../shipping/BITESHIP_ONBOARDING_MANUAL.md).
2. Genuine lifecycle A: rates → eligible booking → provider-confirmed pickup/transit/delivery → verified tracking/inbox reconciliation and local records. Provider-supported simulation actions count only with real sandbox evidence.
3. Genuine lifecycle B: rates → booking → cancellation and confirmed state; exercise timeout/unknown, signed webhook duplicate/out-of-order, retry/crash and no second booking via controlled fault tests. Historical cancellation evidence does not establish both current acceptance lifecycles.
4. Verify separate provider activation, production credential and webhook secret/contract, wallet/budget, time-limited approved pilot count/cost and release mode. Progress through approved disabled/sandbox/shadow/pilot/enabled sequence as supported by current code/policy; no automatic enabling on merge.
5. At send, verify payment, readiness, current policy, eligible items, quota/budget and holds atomically. Booking unknown retains unique reference and reconciles late callbacks/lookups; no manual or automatic duplicate POST. Cancellation/return recognized separately, update fees/subsidy/settlement. No cold-chain assumption; product-specific rules.

## WhatsApp-first support

1. Recover existing official transport, Zammad authority, deterministic default and actual configuration; confirm named business account/number and consent rules. No unofficial automation or scraping. WhatsApp Business app coexistence is not guaranteed by API onboarding.
2. Routine FAQ/menus, product availability and draft order invoke safe backend tools using approved facts. AI optional, opt-in, budget-constrained and fallback to deterministic; no unsupported medical/food claims, invented stock, payment confirmation, override or direct funds.
3. Human service on explicit request, safety complaint, sensitive negotiation or uncertainty. Suppress automated sends during human ownership; record audited handback. Only designated sender, supported session windows/templates, consent and policy. B2B outbound requires existing separate approvals.
4. Prove inbound/outbound on real supported channel, dedup, rate limits, handoff, photo/approved links where supported, outage/retry and runtime OFF. Evaluate Zammad cost and function; migrate only after equivalent handoff, history/consent/routing, rollback and data retention are proven. No simultaneous active senders.

## Marketplace and Sheets

Official seller account API eligibility/scopes, sandbox/import contract, stable external order/listing/SKU IDs and cursor, verified settlement statement. Pilot one channel read-only/controlled CSV first; validate duplicate import, missing SKU, amount changes, delayed sync safety buffer and inventory conflict. Marketplace logistics owns its fulfillment where applicable; no Biteship rebooking same order. If API unavailable, continue direct commerce with controlled intake. Sheets technical registry and synchronization: [05](05-sheets-control-plane.md). External blockers recorded with exact requirement, owner and safe independent next task.

## Reference material

- [iPaymu official developer documentation](https://docs.ipaymu.com/)
- [Biteship documentation](https://biteship.com/en/docs)
- [Google Maps Platform documentation](https://developers.google.com/maps/documentation)
- [Google Sheets API](https://developers.google.com/sheets/api)
- [Meta WhatsApp developer documentation](https://developers.facebook.com/docs/whatsapp/)
- [Shopee Open Platform](https://open.shopee.com/), [TikTok Shop partner center](https://partner.tiktokshop.com/)

These are provider entry points, not claims of Yubie eligibility, current endpoint versions or completed onboarding.
