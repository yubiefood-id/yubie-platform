import { canApplyProviderShipmentStatus, type ShipmentStatus } from "@yubie/domain";
import { createShippingProvider, mapBiteshipStatus } from "@yubie/integrations";
import { PostgresShipmentRepository, PostgresShipmentProviderInbox, PostgresOperations, type Database } from "@yubie/persistence";
import { increment } from "./metrics.js";

const SYSTEM_ACTOR = "system:biteship";

/**
 * ADR-014 steps 8-9: drain the authenticated Biteship inbox idempotently.
 * Forward physical statuses apply monotonically; `picked`/`delivered` drive
 * SERVER-AUTHORIZED order transitions through the same operations command
 * (re-verifying paid payment, holds, lots and the strict stage chain) —
 * never a simulated staff mark. A stage CONFLICT (staff edited concurrently)
 * requeues the event for the next run.
 *
 * An event that names a provider order no shipment references may answer a
 * dispatch whose outcome is unknown (the provider's answer was lost). While
 * any such dispatch is held, the order is read from the provider and, when
 * its reference is ours, folded exactly once before the event is applied.
 * Unrelated orders never cause a lookup, and nothing is ever re-created.
 */
export async function runShipmentNotifications(database: Database, correlationId: string): Promise<void> {
  const inbox = new PostgresShipmentProviderInbox(database);
  const shipments = new PostgresShipmentRepository(database);
  const operations = new PostgresOperations(database, { writesEnabled: true, checkoutAdmission: "enabled", ...(process.env.YUBIE_ENV ? { environment: process.env.YUBIE_ENV } : {}) });
  const now = new Date().toISOString();

  const events = await inbox.claim(10, now);
  if (events.length === 0) return;

  /** Apply one provider status to the shipment that references the order. "requeue" = retry after a concurrent staff edit. */
  const applyOrderStatus = async (providerOrderId: string, rawStatus: string | null, waybillId: string | null, trackingId: string | null, trackingUrl: string | null): Promise<"done" | "requeue"> => {
    const neutral = mapBiteshipStatus(rawStatus);
    if (!neutral) {
      // Never guess a provider status outside the mapped vocabulary; surface it.
      increment("shipment_provider_unmapped_status_total");
      console.warn(JSON.stringify({ level: "warn", event: "worker.shipment_status_unmapped", correlationId, status: rawStatus ?? null }));
      return "done";
    }
    if (neutral === "cancelled" || neutral === "returned" || neutral === "held" || neutral === "failed") {
      await shipments.applyProviderExceptional(providerOrderId, neutral, now);
      increment(`shipment_provider_${neutral}_total`);
      return "done";
    }
    const outcome = await shipments.applyProviderStatus({
      providerOrderId,
      neutralStatus: neutral,
      waybillId,
      trackingId,
      trackingUrl,
      rawStatus: rawStatus ?? "",
      occurredAt: now,
    }, (current, observed) => canApplyProviderShipmentStatus(current as ShipmentStatus, observed as ShipmentStatus));
    increment(outcome.applied ? "shipment_provider_advanced_total" : "shipment_provider_ignored_total");
    if (outcome.applied && outcome.shipment) {
      // A concurrent staff edit changes the fulfillment version: retry on the
      // next run instead of forcing the transition.
      return await advanceOrderFulfillment(operations, shipments, outcome.shipment.orderId, providerOrderId, neutral, waybillId, now) ? "done" : "requeue";
    }
    return "done";
  };

  let provider: ReturnType<typeof createShippingProvider> | undefined;
  let unresolved: boolean | null = null;
  /** Resolve an event for an order no shipment references. True once a held dispatch has been recovered. */
  const recoverUnreferencedOrder = async (providerOrderId: string): Promise<boolean> => {
    if (await shipments.findByProviderOrderId(providerOrderId)) return false;
    if (unresolved === null) unresolved = await shipments.hasUnresolvedDispatch();
    if (!unresolved) return false;
    if (provider === undefined) {
      try {
        provider = createShippingProvider(process.env);
      } catch {
        // A misconfigured provider must not stop status processing: recovery
        // stays unavailable and the dispatch remains held for reconciliation.
        provider = null;
        console.error(JSON.stringify({ level: "error", event: "worker.shipment_recovery_unavailable", correlationId }));
      }
    }
    if (!provider) return false;
    const order = await provider.getOrder(providerOrderId);
    const evidence = order.ok ? order.value : null;
    if (!order.ok || !evidence || evidence.providerOrderId !== providerOrderId || !evidence.referenceId) {
      increment("shipment_recovery_lookup_failed_total");
      return false;
    }
    const outcome = await shipments.recoverUnknownBookingByReference({
      providerOrderId,
      referenceId: evidence.referenceId,
      priceIdr: evidence.priceIdr,
      waybillId: evidence.waybillId,
      trackingId: evidence.trackingId,
      trackingUrl: evidence.trackingUrl,
      courierCompany: evidence.courierCompany,
      courierType: evidence.courierType,
      rawStatus: evidence.rawStatus,
    }, now);
    if (outcome === "recovered") {
      console.log(JSON.stringify({ level: "info", event: "worker.shipment_booking_recovered", correlationId, providerOrderId }));
      increment("shipment_booking_recovered_total");
      // The read is authoritative: apply the provider's current status first.
      await applyOrderStatus(providerOrderId, evidence.rawStatus, evidence.waybillId, evidence.trackingId, evidence.trackingUrl);
      return true;
    }
    if (outcome === "conflict") {
      console.error(JSON.stringify({ level: "warn", event: "worker.shipment_duplicate_booking_evidence", correlationId, providerOrderId }));
      increment("shipment_dispatch_late_observation_total");
    }
    return false;
  };

  for (const event of events) {
    try {
      if (event.providerOrderId) await recoverUnreferencedOrder(event.providerOrderId);
      if (event.event === "order.price") {
        const price = numberField(event.payload.price);
        if (event.providerOrderId && price !== null) {
          await shipments.recordPriceChange({ providerOrderId: event.providerOrderId, priceIdr: price, shippingFeeIdr: numberField(event.payload.shipping_fee ?? event.payload.shipppment_fee), occurredAt: now }, now);
          increment("shipment_price_change_total");
        }
        await inbox.finish(event.id, true);
        continue;
      }
      if (event.event === "order.waybill_id") {
        if (event.providerOrderId && event.waybillId) {
          await shipments.applyProviderStatus({
            providerOrderId: event.providerOrderId,
            neutralStatus: "booked",
            waybillId: event.waybillId,
            trackingId: event.trackingId,
            trackingUrl: null,
            rawStatus: event.status ?? "waybill_update",
            occurredAt: now,
          }, (current, observed) => current === "booking_pending" && observed === "booked");
        }
        await inbox.finish(event.id, true);
        continue;
      }
      // order.status
      if (!event.providerOrderId) {
        await inbox.finish(event.id, true);
        continue;
      }
      if (await applyOrderStatus(event.providerOrderId, event.status, event.waybillId, event.trackingId, trackingUrlFrom(event.payload)) === "requeue") {
        await inbox.finish(event.id, false, "FULFILLMENT_VERSION_CONFLICT");
        continue;
      }
      await inbox.finish(event.id, true);
    } catch (error) {
      const errorCode = error instanceof Error && /^[A-Z0-9_]{1,32}$/.test(error.name) ? error.name : "SHIPMENT_EVENT_FAILED";
      increment("shipment_event_error_total");
      console.error(JSON.stringify({ level: "error", event: "worker.shipment_event_failed", correlationId, inboxId: event.id, errorCode: String((error as { code?: unknown })?.code ?? errorCode) }));
      await inbox.finish(event.id, false, "SHIPMENT_EVENT_FAILED");
    }
  }
}

async function advanceOrderFulfillment(operations: PostgresOperations, shipments: PostgresShipmentRepository, orderId: string, providerOrderId: string, neutral: ShipmentStatus, waybillId: string | null, now: string): Promise<boolean> {
  const shipment = await shipments.findByProviderOrderId(providerOrderId);
  if (!shipment) return true;
  const stage = neutral === "delivered" ? "delivered" : neutral === "picked" ? "shipped" : null;
  if (!stage) return true;
  const carrier = `biteship:${shipment.courierCompany ?? "courier"}`.slice(0, 100);
  const tracking = (waybillId ?? shipment.waybillId ?? providerOrderId).slice(0, 120);
  try {
    const current = await operations.fulfillmentStage(orderId);
    await operations.fulfill(SYSTEM_ACTOR, `${neutral}-${providerOrderId}`.replace(/[^A-Za-z0-9_-]/g, "_"), orderId, {
      expectedVersion: current?.version ?? 0,
      stage,
      ...(stage === "shipped" || !current?.carrier ? { carrier, trackingNumber: tracking } : {}),
      reason: `Biteship provider ${neutral} confirmed${stage === "delivered" ? " delivery" : " pickup"}`,
    });
    increment(`shipment_order_${stage}_total`);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === "CONFLICT") return false;
    // Business guards (payment unverified, holds, bad lots) must block the
    // transition — surface it and leave the event requeue decision explicit.
    if (code === "FORBIDDEN" || code === "VALIDATION") {
      console.error(JSON.stringify({ level: "error", event: "worker.shipment_order_transition_blocked", orderId, providerOrderId, neutral, code: String(code), at: now }));
      return true;
    }
    throw error;
  }
}

function numberField(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function trackingUrlFrom(payload: Record<string, unknown>): string | null {
  return typeof payload.courier_link === "string" && payload.courier_link.startsWith("https://") ? payload.courier_link.slice(0, 300) : null;
}
