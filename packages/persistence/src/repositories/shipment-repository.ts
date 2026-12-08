import { sql } from "drizzle-orm";
import { canTransitionShipment, type ShipmentStatus } from "@yubie/domain";
import type { Database } from "../client.js";


/**
 * Shipment lifecycle store (ADR-014 steps 5-9). Every mutating method runs
 * inside the caller's transaction; provider HTTP happens in the worker, never
 * here. The dispatch lease is the write-ahead record: it is persisted and
 * COMMITted before any Biteship call so a crash can never lose or duplicate
 * a booking intent.
 */
export class PostgresShipmentRepository {
  constructor(private readonly database: Database) {}

  /**
   * Idempotently create the not_ready shipment for an auto-shippable order
   * (payment success). Courier orders always qualify; a free_promotional
   * order qualifies ONLY when it carries a subsidized server quote
   * (Issue #73 P0-C) — historic plain-free orders stay manual and are never
   * backfilled.
   */
  async ensureForPaidOrder(input: { orderId: string; checkoutRef: string; shipping: { policy: string; quoteId?: string | undefined; amount: number; providerAmountIdr?: number | undefined; subsidyAmountIdr?: number | undefined; taxAmountIdr?: number | undefined } | null; currency: string }, now: string): Promise<"created" | "existing" | "skipped"> {
    if (!input.shipping) return "skipped";
    const autoShippable = input.shipping.policy === "courier" || (input.shipping.policy === "free_promotional" && typeof input.shipping.quoteId === "string" && input.shipping.quoteId.length > 0);
    if (!autoShippable) return "skipped";
    const id = `shp_${sqlFraction(input.orderId)}`;
    const rows = await this.database.db.execute(sql`INSERT INTO shipments
      (id,order_id,package_index,dispatch_generation,reference_id,status,quote_id,quoted_amount_idr,currency,weight_grams,version,created_at,updated_at)
      VALUES (${id},${input.orderId},0,1,${`ybshp-${sanitizeRef(input.checkoutRef)}-p0-g1`},'not_ready',${input.shipping.quoteId ?? null},${input.shipping.amount},${input.currency === "IDR" ? "IDR" : "IDR"},null,1,${now}::timestamptz,${now}::timestamptz)
      ON CONFLICT(order_id,package_index) DO NOTHING RETURNING id`);
    if (rows.length === 0) return "existing";
    await this.database.db.execute(sql`INSERT INTO shipment_finance_events (id,shipment_id,order_id,kind,amount_idr,currency,provider_ref,policy_version,snapshot,created_at)
      VALUES (${`fin_${sqlFraction(input.orderId)}_charge`},${id},${input.orderId},'customer_charged',${input.shipping.amount},'IDR',${input.shipping.quoteId ?? null},'order-snapshot', ${JSON.stringify({ quotedAmountIdr: input.shipping.amount, providerAmountIdr: input.shipping.providerAmountIdr ?? null, subsidyAmountIdr: input.shipping.subsidyAmountIdr ?? null, taxAmountIdr: input.shipping.taxAmountIdr ?? null })}::jsonb,${now}::timestamptz)
      ON CONFLICT DO NOTHING`);
    const subsidy = input.shipping.subsidyAmountIdr ?? 0;
    if (subsidy > 0) {
      await this.database.db.execute(sql`INSERT INTO shipment_finance_events (id,shipment_id,order_id,kind,amount_idr,currency,provider_ref,policy_version,snapshot,created_at)
        VALUES (${`fin_${sqlFraction(input.orderId)}_subsidy`},${id},${input.orderId},'merchant_subsidy',${subsidy},'IDR',${input.shipping.quoteId ?? null},'free-subsidy-v1', ${JSON.stringify({ customerShippingIdr: 0, providerAmountIdr: input.shipping.providerAmountIdr ?? null })}::jsonb,${now}::timestamptz)
        ON CONFLICT DO NOTHING`);
    }
    return "created";
  }

  /** Staff packed the physical package: shipment ready + a pending dispatch intent, atomically. */
  async markReadyForDispatch(input: { orderId: string; weightGrams: number | null; actor: string }, now: string): Promise<void> {
    await this.database.client.begin(tx => markShipmentReadyForDispatchTx(tx, input, now));
  }

  /**
   * Issue #73 P0-B — dispatch-time business blockers, mirroring the ops
   * fulfill guards (payment verified, no holds, no refund execution, no
   * recalled/quarantined/expired lots) plus quote-consistency: the consumed
   * quote must exist and belong to this order. Returns a machine-readable
   * block code or null when dispatch may proceed.
   */
  async dispatchBlockers(shipmentId: string, orderId: string): Promise<string | null> {
    const rows = await this.database.client`SELECT CASE
        WHEN o.fulfillment_hold IS NOT NULL THEN 'ORDER_HOLD'
        WHEN EXISTS (SELECT 1 FROM ops_refund_executions r WHERE r.order_id=${orderId}) THEN 'REFUND_HOLD'
        WHEN EXISTS (SELECT 1 FROM inventory_reservations rv JOIN inventory_lots l ON l.id=rv.lot_id
            WHERE rv.order_id=${orderId} AND rv.status IN ('active','consumed')
              AND (l.status IN ('recalled','quarantined','received') OR l.expiry_date<=CURRENT_DATE)) THEN 'INVENTORY_BLOCKED'
        WHEN NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id=${orderId} AND p.status='succeeded'
            AND (p.reconciliation_state IS NULL OR p.reconciliation_state IN ('', 'reconciled_by_webhook'))
            AND p.amount=o.grand_total_amount AND p.currency='IDR' AND o.currency='IDR') THEN 'PAYMENT_UNVERIFIED'
        WHEN s.quote_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM shipping_quotes q WHERE q.id=s.quote_id AND q.status='consumed' AND q.order_id=${orderId}) THEN 'QUOTE_MISMATCH'
        ELSE NULL
      END AS blocker
      FROM shipments s JOIN orders o ON o.id=s.order_id WHERE s.id=${shipmentId}`;
    const row = (rows as unknown as Array<{ blocker: string | null }>)[0];
    return row ? row.blocker : "SHIPMENT_MISSING";
  }

  /**
   * Block dispatch with a machine-readable reason: shipment -> held (a legal
   * transition from ready/booking_pending), intent back to pending, and an
   * append-only audit event. No provider call may have happened for this
   * lease; the operator fixes data and requeues.
   */
  async blockDispatch(input: DispatchFence & { reason: string }, now: string): Promise<"applied" | "stale"> {
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const locked = await tx`SELECT i.id FROM shipment_dispatch_intents i JOIN shipments s ON s.id=i.shipment_id
        WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId} AND i.generation=${input.dispatchGeneration}
          AND i.reference_id=${input.referenceId} AND i.attempts=${input.attempts} AND i.lease_version=2
          AND i.state='leased' AND i.lease_expires_at>${now}::timestamptz
          AND s.order_id=${input.orderId} AND s.dispatch_generation=i.generation AND s.reference_id=i.reference_id
          AND s.status='booking_pending' AND s.provider_order_id IS NULL FOR UPDATE OF i,s`;
      if (!locked.length) return "stale";
      await tx`UPDATE shipments SET status='held', blocked_reason=${input.reason}, version=version+1, updated_at=${now}::timestamptz WHERE id=${input.shipmentId}`;
      await tx`UPDATE shipment_dispatch_intents SET state='pending', lease_expires_at=NULL, last_error_code=${input.reason}, updated_at=${now}::timestamptz WHERE id=${input.intentId}`;
      await tx`UPDATE shipment_pilot_ledger SET state='released', updated_at=${now}::timestamptz WHERE shipment_id=${input.shipmentId} AND state='reserved'`;
      await tx`INSERT INTO audit_events (id, actor, action, resource_type, resource_id, occurred_at)
        VALUES (${"aud_" + Math.random().toString(36).slice(2, 14)}, 'system:dispatch', 'shipment.dispatch_blocked', 'shipment', ${input.shipmentId}, ${now}::timestamptz)`;
      return "applied";
    });
  }

  /** Requeue only the current, proven pre-send pending intent. */
  async requeueHeldShipment(input: { orderId: string; actor: string }, now: string): Promise<boolean> {
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const rows = await tx`UPDATE shipments s SET status='ready', blocked_reason=NULL, version=version+1, updated_at=${now}::timestamptz
        WHERE s.order_id=${input.orderId} AND s.status='held' AND s.provider_order_id IS NULL
          AND EXISTS (SELECT 1 FROM shipment_dispatch_intents i WHERE i.shipment_id=s.id AND i.generation=s.dispatch_generation
            AND i.reference_id=s.reference_id AND i.state='pending' AND (i.lease_version=2 OR i.attempts=0))
          AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_intents i WHERE i.shipment_id=s.id
            AND (i.state IN ('leased','dispatched','unknown') OR (i.lease_version=1 AND i.state='pending' AND i.attempts>0)))
          AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_late_observations obs JOIN shipment_dispatch_intents prior ON prior.id=obs.intent_id WHERE prior.shipment_id=s.id)
        RETURNING s.id`;
      if (!rows.length) return false;
      for (const row of rows) {
        await tx`UPDATE shipment_dispatch_intents i SET last_error_code=NULL, updated_at=${now}::timestamptz
          FROM shipments s WHERE i.shipment_id=s.id AND s.id=${String(row.id)}
            AND i.generation=s.dispatch_generation AND i.reference_id=s.reference_id AND i.state='pending'`;
      }
      await tx`INSERT INTO audit_events (id, actor, action, resource_type, resource_id, occurred_at)
        VALUES (${"aud_" + Math.random().toString(36).slice(2, 14)}, ${input.actor}, 'shipment.dispatch_requeued', 'shipment', ${input.orderId}, ${now}::timestamptz)`;
      return true;
    });
  }

  /**
   * Lease up to `limit` ready dispatch intents (pending, or leased with an
   * expired lease) and flip their shipments to booking_pending, returning the
   * booking context. COMMIT happens before any provider call.
   *
   * Issue #73 P0-A — with `bounds`, the claim IS the atomic reservation
   * ledger, all inside ONE transaction under a pilot-quota advisory lock:
   *
   *   usage = committed (every shipment that ever received a provider order,
   *           cost GREATEST(actual, quoted), all-time per pilot)
   *         + reserved (shipments without a provider order whose dispatch
   *           intent is leased/dispatched, or whose outcome is ambiguous —
   *           booking_pending/booking_unknown hold quota until reconciled)
   *
   *   admission = one slot per lease while committed+reserved+quoted stays
   *   within budget; a shipment with no quoted amount is never admitted in
   *   bounded mode (unbounded cost). Two concurrent workers serialize on the
   *   advisory lock, so hard limits cannot be exceeded by batching, retries
   *   or crashes (an expired lease is reclaimed but keeps reserving until its
   *   reference resolves the booking or a definitive failure).
   */
  async claimDispatchIntents(limit: number, now: string, leaseMs: number, bounds?: { maxBookings: number; budgetIdr: number }): Promise<DispatchLease[]> {
    const leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString();
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      // A legacy lease has no durable pre-send proof. A marked lease may
      // already have reached the provider. Neither can be replayed on expiry.
      await tx`WITH held AS (
        UPDATE shipment_dispatch_intents SET state='unknown',
          last_error_code=CASE WHEN lease_version=1 THEN 'LEGACY_LEASE_UNCERTAIN' ELSE 'DISPATCH_OUTCOME_UNKNOWN' END,
          updated_at=${now}::timestamptz
        WHERE (state='dispatched' AND (lease_expires_at IS NULL OR lease_expires_at<=${now}::timestamptz))
          OR (lease_version=1 AND ((state='leased' AND (lease_expires_at IS NULL OR lease_expires_at<=${now}::timestamptz)) OR (state='pending' AND attempts>0)))
        RETURNING shipment_id,generation,reference_id)
        UPDATE shipments s SET status='booking_unknown', version=version+1, updated_at=${now}::timestamptz
        FROM held h WHERE s.id=h.shipment_id AND s.dispatch_generation=h.generation AND s.reference_id=h.reference_id
          AND s.provider_order_id IS NULL AND s.status IN ('ready','booking_pending','held')`;
      await tx`WITH exhausted AS (
        UPDATE shipment_dispatch_intents SET state='dead', last_error_code='UNSENT_LEASE_EXHAUSTED', updated_at=${now}::timestamptz
        WHERE state='leased' AND lease_version=2 AND lease_expires_at<=${now}::timestamptz AND attempts>=max_attempts
        RETURNING shipment_id,generation,reference_id)
        UPDATE shipments s SET status='failed', version=version+1, updated_at=${now}::timestamptz
        FROM exhausted e WHERE s.id=e.shipment_id AND s.dispatch_generation=e.generation AND s.reference_id=e.reference_id
          AND s.provider_order_id IS NULL AND s.status='booking_pending'`;
      let admittedIds: string[] | null = null;
      if (bounds) {
        // An unmatched late success represents possible unaccounted external
        // spend. Stop further pilot admissions until audited reconciliation.
        const unresolvedLate = await tx`SELECT 1 FROM shipment_dispatch_late_observations LIMIT 1`;
        if (unresolvedLate.length) return [];
        // One READ COMMITTED statement snapshot must count both states.
        // Booking completion can commit between separate SELECTs despite the
        // claim advisory lock, making a reserved shipment disappear from usage.
        const usage = (await tx`WITH usage AS (
          SELECT CASE
            WHEN q.id IS NOT NULL THEN GREATEST(COALESCE(s.actual_amount_idr,0),COALESCE(s.quoted_amount_idr,0),q.provider_amount_idr)
            WHEN s.quote_id IS NULL THEN GREATEST(COALESCE(s.actual_amount_idr,0),COALESCE(s.quoted_amount_idr,0))
            ELSE NULL END AS cost_idr
          FROM shipments s
          LEFT JOIN shipping_quotes q ON q.id=s.quote_id AND q.order_id=s.order_id AND q.status='consumed'
          WHERE s.provider_order_id IS NOT NULL
            OR (s.provider_order_id IS NULL
              AND EXISTS (SELECT 1 FROM shipment_dispatch_intents i WHERE i.shipment_id=s.id AND i.state IN ('leased','dispatched','unknown'))))
          SELECT COUNT(*)::int AS bookings,
            COALESCE(SUM(CASE WHEN cost_idr > 0 THEN cost_idr ELSE ${bounds.budgetIdr} END),0)::bigint AS committed
          FROM usage`)[0] as { bookings: number; committed: string };
        let slots = bounds.maxBookings - Number(usage.bookings);
        let budgetLeft = bounds.budgetIdr - Number(usage.committed);
        // New pilot admissions require the authoritative consumed quote. The
        // customer's charge can be zero; never reserve zero for unknown cost.
        const candidates = (await tx`SELECT i.id, (i.state='leased') AS reclaim,
            GREATEST(COALESCE(s.actual_amount_idr,0),COALESCE(s.quoted_amount_idr,0),q.provider_amount_idr) AS cost_idr
          FROM shipment_dispatch_intents i JOIN shipments s ON s.id=i.shipment_id
          JOIN shipping_quotes q ON q.id=s.quote_id AND q.order_id=s.order_id AND q.status='consumed' AND q.provider_amount_idr>0
          WHERE ((i.state='pending' AND (i.lease_version=2 OR i.attempts=0)) OR (i.state='leased' AND i.lease_version=2 AND i.lease_expires_at<=${now}::timestamptz))
            AND i.attempts<i.max_attempts AND s.status IN ('ready','booking_pending') AND s.provider_order_id IS NULL
            AND i.generation=s.dispatch_generation AND i.reference_id=s.reference_id
            AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_late_observations obs JOIN shipment_dispatch_intents prior ON prior.id=obs.intent_id WHERE prior.shipment_id=s.id)
            AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_intents other WHERE other.shipment_id=s.id AND other.id<>i.id
              AND (other.state IN ('leased','dispatched','unknown') OR (other.lease_version=1 AND other.state='pending' AND other.attempts>0)))
          ORDER BY i.created_at FOR UPDATE OF i SKIP LOCKED`) as unknown as Array<{ id: string; cost_idr: number; reclaim: boolean }>;
        admittedIds = [];
        for (const candidate of candidates) {
          if (admittedIds.length >= limit) break;
          const cost = Number(candidate.cost_idr);
          if (!Number.isSafeInteger(cost) || cost <= 0) continue;
          // A current v2 unsent expired lease already owns its reservation.
          if (candidate.reclaim) {
            // Reuse an already-counted reservation at the cap, but do not
            // start a send if observed commitments now exceed the bounds.
            if (slots>=0 && budgetLeft>=0) admittedIds.push(candidate.id);
            continue;
          }
          if (slots <= 0 || cost > budgetLeft) continue;
          admittedIds.push(candidate.id);
          slots -= 1;
          budgetLeft -= cost;
        }
        if (admittedIds.length === 0) return [];
      }
      // postgres.js tagged template (not drizzle execute): drizzle's prepared
      // path drops the RETURNING rows of this CTE-UPDATE shape in pg driver 2.x.
      const rows = admittedIds
        ? await tx`UPDATE shipment_dispatch_intents i SET state='leased', lease_version=2, attempts=i.attempts+1, lease_expires_at=${leaseUntil}::timestamptz, updated_at=${now}::timestamptz
            WHERE i.id = ANY(${sqlArray(admittedIds)}) RETURNING i.id, i.shipment_id, i.attempts, i.max_attempts`
        : await tx`WITH claimed AS (
            SELECT i.id FROM shipment_dispatch_intents i
            JOIN shipments s ON s.id=i.shipment_id
            WHERE ((i.state='pending' AND (i.lease_version=2 OR i.attempts=0)) OR (i.state='leased' AND i.lease_version=2 AND i.lease_expires_at<=${now}::timestamptz))
            AND i.attempts<i.max_attempts AND s.status IN ('ready','booking_pending') AND s.provider_order_id IS NULL
            AND i.generation=s.dispatch_generation AND i.reference_id=s.reference_id
            AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_late_observations obs JOIN shipment_dispatch_intents prior ON prior.id=obs.intent_id WHERE prior.shipment_id=s.id)
            AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_intents other WHERE other.shipment_id=s.id AND other.id<>i.id
              AND (other.state IN ('leased','dispatched','unknown') OR (other.lease_version=1 AND other.state='pending' AND other.attempts>0)))
            ORDER BY i.created_at LIMIT ${limit} FOR UPDATE OF i SKIP LOCKED)
          UPDATE shipment_dispatch_intents i SET state='leased', lease_version=2, attempts=i.attempts+1, lease_expires_at=${leaseUntil}::timestamptz, updated_at=${now}::timestamptz
          FROM claimed WHERE i.id=claimed.id RETURNING i.id, i.shipment_id, i.attempts, i.max_attempts`;
      const claimedRows = rows as unknown as Array<{ id: string; shipment_id: string; attempts: number; max_attempts: number }>;
      const leases: DispatchLease[] = [];
      for (const claimed of claimedRows) {
        const context = (await tx`SELECT s.id AS shipment_id, s.order_id, s.reference_id, s.dispatch_generation, s.quote_id, s.weight_grams,
            o.checkout_ref, o.customer_name, o.customer_phone, o.delivery_jsonb, o.shipping_jsonb, o.lines_jsonb, o.currency,
            q.courier_company, q.courier_service_code AS courier_service_code, q.courier_service_code AS courier_type, q.courier_service_name, q.service_type, q.delivery_type, q.quoted_origin,
            org.contact_name AS origin_contact_name, org.contact_phone AS origin_contact_phone, org.address AS origin_address, org.postal_code AS origin_postal_code, org.latitude AS origin_latitude, org.longitude AS origin_longitude
          FROM shipments s
          JOIN orders o ON o.id=s.order_id
          LEFT JOIN shipping_quotes q ON q.id=s.quote_id
          LEFT JOIN shipping_origins org ON org.id=q.origin_id
          WHERE s.id=${claimed.shipment_id}`) as unknown as Array<Record<string, unknown>>;
        const c = context[0];
        if (!c) continue;
        await tx`UPDATE shipments SET status='booking_pending', version=version+1, updated_at=${now}::timestamptz WHERE id=${String(c.shipment_id)}`;
        leases.push({ ...mapLease(c), intentId: claimed.id, attempts: Number(claimed.attempts), maxAttempts: Number(claimed.max_attempts) });
      }
      return leases;
    });
  }

  /** Persist the current attempt's send boundary before any provider HTTP. */
  async markDispatchSent(input: DispatchFence, now: string): Promise<boolean> {
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const rows = await tx`UPDATE shipment_dispatch_intents i SET state='dispatched', updated_at=${now}::timestamptz
        FROM shipments s WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId}
          AND i.generation=${input.dispatchGeneration} AND i.reference_id=${input.referenceId}
          AND i.attempts=${input.attempts} AND i.lease_version=2 AND i.state='leased'
          AND i.lease_expires_at>${now}::timestamptz AND s.id=i.shipment_id AND s.order_id=${input.orderId}
          AND s.dispatch_generation=i.generation AND s.reference_id=i.reference_id
          AND s.status='booking_pending' AND s.provider_order_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_late_observations obs JOIN shipment_dispatch_intents prior ON prior.id=obs.intent_id WHERE prior.shipment_id=s.id)
        RETURNING i.id`;
      return rows.length===1;
    });
  }

  /** Provider accepted the booking (or a reference-conflict recovery verified by getOrder). */
  /**
   * Provider accepted the booking (or a reference-conflict recovery verified
   * by getOrder). Ledger row flips reserved->committed in the SAME
   * transaction as the provider-order persistence, so pilot accounting can
   * never drift.
   */
  async recordBookingAccepted(input: DispatchFence & { providerOrderId: string; priceIdr: number | null; waybillId: string | null; trackingId: string | null; trackingUrl: string | null; courierCompany: string | null; courierType: string | null; rawStatus: string | null }, now: string): Promise<"applied" | "stale"> {
    return await this.database.client.begin(async tx => {
      // Publish actual provider cost under the same lock as pilot admission.
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const owned = await tx`SELECT i.id,i.max_attempts FROM shipment_dispatch_intents i JOIN shipments s ON s.id=i.shipment_id
        WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId} AND i.generation=${input.dispatchGeneration}
          AND i.reference_id=${input.referenceId} AND i.attempts=${input.attempts} AND i.lease_version=2
          AND i.state IN ('dispatched','unknown') AND s.order_id=${input.orderId}
          AND s.dispatch_generation=i.generation AND s.reference_id=i.reference_id
          AND s.status IN ('booking_pending','booking_unknown') AND s.provider_order_id IS NULL FOR UPDATE OF i,s`;
      if (!owned.length) {
        // Keep a late success for reconciliation, not as financial authority.
        await tx`INSERT INTO shipment_dispatch_late_observations (intent_id,attempts,provider_order_id,reference_id,price_idr,observed_at)
          SELECT i.id,${input.attempts},${input.providerOrderId},i.reference_id,${input.priceIdr},${now}::timestamptz
          FROM shipment_dispatch_intents i WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId}
            AND i.generation=${input.dispatchGeneration} AND i.reference_id=${input.referenceId} AND i.attempts>=${input.attempts}
            AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.id=i.shipment_id AND s.dispatch_generation=i.generation
              AND s.reference_id=i.reference_id AND s.provider_order_id=${input.providerOrderId} AND i.state='complete' AND i.attempts=${input.attempts})
          ON CONFLICT DO NOTHING`;
        return "stale";
      }
      await tx`UPDATE shipments SET status='booked', provider_order_id=${input.providerOrderId}, courier_company=COALESCE(${input.courierCompany},courier_company), courier_service=COALESCE(courier_service,${input.courierCompany}), courier_type=COALESCE(courier_type,${input.courierType}), waybill_id=COALESCE(${input.waybillId},waybill_id), tracking_id=COALESCE(${input.trackingId},tracking_id), tracking_url=COALESCE(${input.trackingUrl},tracking_url), actual_amount_idr=COALESCE(${input.priceIdr},actual_amount_idr), latest_provider_status=${input.rawStatus}, version=version+1, updated_at=${now}::timestamptz WHERE id=${input.shipmentId} AND status IN ('booking_pending','booking_unknown','ready')`;
      await tx`UPDATE shipment_dispatch_intents SET state='complete', updated_at=${now}::timestamptz WHERE id=${input.intentId}`;
      await tx`INSERT INTO shipment_pilot_ledger (id, shipment_id, reference_id, state, amount_idr, created_at, updated_at)
        VALUES (${"led_" + Math.random().toString(36).slice(2, 14)}, ${input.shipmentId}, ${input.referenceId}, 'committed', ${input.priceIdr ?? 0}, ${now}::timestamptz, ${now}::timestamptz)
        ON CONFLICT (shipment_id) DO UPDATE SET state='committed', amount_idr=COALESCE(EXCLUDED.amount_idr, shipment_pilot_ledger.amount_idr), updated_at=EXCLUDED.updated_at`;
      if (input.priceIdr !== null) {
        await tx`INSERT INTO shipment_finance_events (id,shipment_id,order_id,kind,amount_idr,currency,provider_ref,snapshot,created_at)
          VALUES (${`fin_${sqlFraction(input.shipmentId)}_booked`},${input.shipmentId},${input.orderId},'provider_booked',${input.priceIdr},'IDR',${input.providerOrderId},${JSON.stringify({ referenceId: input.referenceId, rawStatus: input.rawStatus })}::jsonb,${now}::timestamptz) ON CONFLICT DO NOTHING`;
      }
      return "applied";
    });
  }

  /** Definitive provider refusal (validation): intent dead or retried on a new generation by ops. */
  async recordBookingRefused(input: DispatchFence & { errorCode: string }, now: string): Promise<"applied" | "stale"> {
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const owned = await tx`SELECT i.id,i.max_attempts FROM shipment_dispatch_intents i JOIN shipments s ON s.id=i.shipment_id
        WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId} AND i.generation=${input.dispatchGeneration}
          AND i.reference_id=${input.referenceId} AND i.attempts=${input.attempts} AND i.lease_version=2
          AND i.state IN ('dispatched','unknown') AND s.order_id=${input.orderId}
          AND s.dispatch_generation=i.generation AND s.reference_id=i.reference_id
          AND s.status IN ('booking_pending','booking_unknown') AND s.provider_order_id IS NULL FOR UPDATE OF i,s`;
      if (!owned.length) return "stale";
      const dead = input.attempts>=Number(owned[0]?.max_attempts);
      await tx`UPDATE shipment_dispatch_intents SET state=${dead ? "dead" : "pending"}, lease_expires_at=NULL, last_error_code=${input.errorCode}, updated_at=${now}::timestamptz WHERE id=${input.intentId}`;
      await tx`UPDATE shipments SET status=${dead ? "failed" : "ready"}, version=version+1, updated_at=${now}::timestamptz WHERE id=${input.shipmentId}`;
      if (dead) await tx`UPDATE shipment_pilot_ledger SET state='released', updated_at=${now}::timestamptz WHERE shipment_id=${input.shipmentId} AND state='reserved'`;
      return "applied";
    });
  }

  /** Ambiguous outcome: freeze the current attempt, never blindly retry. */
  async recordBookingUnknown(input: DispatchFence & { errorCode: string }, now: string): Promise<"applied" | "stale"> {
    return await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const owned = await tx`SELECT i.id,i.max_attempts FROM shipment_dispatch_intents i JOIN shipments s ON s.id=i.shipment_id
        WHERE i.id=${input.intentId} AND i.shipment_id=${input.shipmentId} AND i.generation=${input.dispatchGeneration}
          AND i.reference_id=${input.referenceId} AND i.attempts=${input.attempts} AND i.lease_version=2
          AND i.state IN ('dispatched','unknown') AND s.order_id=${input.orderId}
          AND s.dispatch_generation=i.generation AND s.reference_id=i.reference_id
          AND s.status IN ('booking_pending','booking_unknown') AND s.provider_order_id IS NULL FOR UPDATE OF i,s`;
      if (!owned.length) return "stale";
      await tx`UPDATE shipment_dispatch_intents SET state='unknown', last_error_code=${input.errorCode}, updated_at=${now}::timestamptz WHERE id=${input.intentId}`;
      await tx`UPDATE shipments SET status='booking_unknown', version=version+1, updated_at=${now}::timestamptz WHERE id=${input.shipmentId}`;
      return "applied";
    });
  }

  /** Attempt to advance the physical chain with a monotonic guard; returns the effective status. */
  async applyProviderStatus(input: { providerOrderId: string; neutralStatus: string; waybillId: string | null; trackingId: string | null; trackingUrl: string | null; rawStatus: string; occurredAt: string }, canAdvance: (current: string, observed: string) => boolean): Promise<{ applied: boolean; shipment: { id: string; orderId: string; status: string } | null }> {
    const rows = await this.database.db.execute(sql`SELECT id,order_id,status FROM shipments WHERE provider_order_id=${input.providerOrderId} FOR UPDATE`);
    const row = rows[0] as { id: string; order_id: string; status: string } | undefined;
    if (!row) return { applied: false, shipment: null };
    if (!canAdvance(row.status, input.neutralStatus)) {
      await this.database.db.execute(sql`UPDATE shipments SET latest_provider_status=${input.rawStatus}, last_provider_event_at=${input.occurredAt}::timestamptz, updated_at=${input.occurredAt}::timestamptz WHERE id=${row.id}`);
      return { applied: false, shipment: { id: row.id, orderId: row.order_id, status: row.status } };
    }
    await this.database.db.execute(sql`UPDATE shipments SET status=${input.neutralStatus}, waybill_id=COALESCE(${input.waybillId},waybill_id), tracking_id=COALESCE(${input.trackingId},tracking_id), tracking_url=COALESCE(${input.trackingUrl},tracking_url), latest_provider_status=${input.rawStatus}, last_provider_event_at=${input.occurredAt}::timestamptz, version=version+1, updated_at=${input.occurredAt}::timestamptz WHERE id=${row.id}`);
    return { applied: true, shipment: { id: row.id, orderId: row.order_id, status: input.neutralStatus } };
  }

  /** Provider price change: Yubie expense/review event; the customer total never moves. */
  async recordPriceChange(input: { providerOrderId: string; priceIdr: number; shippingFeeIdr: number | null; occurredAt: string }, now: string): Promise<void> {
    // Serialize known price adjustments with pilot admission; keep the
    // provider amount and its finance event in the same transaction.
    await this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))`;
      const rows = await tx`SELECT id,order_id,quoted_amount_idr,actual_amount_idr FROM shipments WHERE provider_order_id=${input.providerOrderId} FOR UPDATE`;
      const row = rows[0] as unknown as { id: string; order_id: string; quoted_amount_idr: number | null; actual_amount_idr: number | null } | undefined;
      if (!row) return;
      await tx`UPDATE shipments SET actual_amount_idr=${input.priceIdr}, version=version+1, updated_at=${now}::timestamptz WHERE id=${row.id}`;
      await tx`INSERT INTO shipment_finance_events (id,shipment_id,order_id,kind,amount_idr,currency,provider_ref,snapshot,created_at)
        VALUES (${`fin_${sqlFraction(row.id)}_price_${Date.parse(input.occurredAt)}`},${row.id},${row.order_id},'price_adjustment',${input.priceIdr},'IDR',${input.providerOrderId},${JSON.stringify({ shippingFeeIdr: input.shippingFeeIdr, quotedAmountIdr: row.quoted_amount_idr, previousActualIdr: row.actual_amount_idr })}::jsonb,${now}::timestamptz) ON CONFLICT DO NOTHING`;
    });
  }

  /** Exceptional provider statuses (cancelled/lost/returned): guarded by the domain transition map. */
  async applyProviderExceptional(providerOrderId: string, status: ShipmentStatus, now: string): Promise<boolean> {
    const rows = await this.database.db.execute(sql`SELECT id,status FROM shipments WHERE provider_order_id=${providerOrderId} FOR UPDATE`);
    const row = rows[0] as { id: string; status: string } | undefined;
    if (!row) return false;
    if (!canTransitionShipment(row.status as ShipmentStatus, status)) return false;
    await this.database.client.begin(async tx => {
      await tx`UPDATE shipments SET status=${status}, version=version+1, updated_at=${now}::timestamptz WHERE id=${row.id}`;
      if (status === "cancelled" || status === "failed") {
        await tx`UPDATE shipment_pilot_ledger SET state='released', updated_at=${now}::timestamptz WHERE shipment_id=${row.id} AND state='reserved'`;
      }
    });
    return true;
  }

  /** PII-free tracking view for the checkout-token holder (ADR-014 step 9 display). */
  async findPublicByCheckoutToken(token: string): Promise<{
    status: string; courierCompany: string | null; courierService: string | null;
    waybillId: string | null; trackingId: string | null; trackingUrl: string | null;
    latestProviderStatus: string | null; updatedAt: string;
  } | null> {
    const rows = await this.database.db.execute(sql`SELECT s.status, s.courier_company, s.courier_service, s.waybill_id, s.tracking_id, s.tracking_url, s.latest_provider_status, s.updated_at
      FROM shipments s JOIN orders o ON o.id=s.order_id WHERE o.checkout_public_token=${token} LIMIT 1`);
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      status: String(row.status),
      courierCompany: row.courier_company ? String(row.courier_company) : null,
      courierService: row.courier_service ? String(row.courier_service) : null,
      waybillId: row.waybill_id ? String(row.waybill_id) : null,
      trackingId: row.tracking_id ? String(row.tracking_id) : null,
      trackingUrl: row.tracking_url ? String(row.tracking_url) : null,
      latestProviderStatus: row.latest_provider_status ? String(row.latest_provider_status) : null,
      updatedAt: new Date(row.updated_at as string).toISOString(),
    };
  }

  async findByProviderOrderId(providerOrderId: string): Promise<{ id: string; orderId: string; status: string; waybillId: string | null; courierCompany: string | null } | null> {
    const rows = await this.database.db.execute(sql`SELECT id,order_id,status,waybill_id,courier_company FROM shipments WHERE provider_order_id=${providerOrderId}`);
    const row = rows[0] as { id: string; order_id: string; status: string; waybill_id: string | null; courier_company: string | null } | undefined;
    return row ? { id: row.id, orderId: row.order_id, status: row.status, waybillId: row.waybill_id, courierCompany: row.courier_company } : null;
  }

  /** Pilot usage snapshot (observability; enforcement lives in the bounded claim): every provider order ever created, cost GREATEST(actual, quoted). */
  async pilotUsage(now: string): Promise<{ bookings: number; committedIdr: number }> {
    void now;
    const rows = await this.database.client`SELECT COUNT(*) FILTER (WHERE l.state <> 'released')::int AS bookings,
        COALESCE(SUM(CASE WHEN l.state='committed' THEN GREATEST(l.amount_idr, COALESCE(s.actual_amount_idr, 0)) ELSE l.amount_idr END),0)::bigint AS cost
      FROM shipment_pilot_ledger l JOIN shipments s ON s.id=l.shipment_id WHERE l.state <> 'released'`;
    const row = (rows as unknown as Array<{ bookings: number; cost: string }>)[0] ?? { bookings: 0, cost: "0" };
    return { bookings: row.bookings, committedIdr: Number(row.cost) };
  }
}

export type DispatchFence = Pick<DispatchLease, "intentId" | "shipmentId" | "orderId" | "referenceId" | "dispatchGeneration" | "attempts">;

export interface DispatchLease {
  intentId: string;
  attempts: number;
  maxAttempts: number;
  shipmentId: string;
  orderId: string;
  referenceId: string;
  dispatchGeneration: number;
  quoteId: string | null;
  weightGrams: number | null;
  checkoutRef: string;
  customerName: string | null;
  customerPhone: string | null;
  delivery: Record<string, unknown> | null;
  shipping: Record<string, unknown> | null;
  lines: unknown[];
  courierCompany: string | null;
  courierServiceCode: string | null;
  courierServiceName: string | null;
  courierType: string | null;
  deliveryType: string | null;
  quotedOrigin: unknown;
  origin: { contactName: string; contactPhone: string; address: string; postalCode: string | null; latitude: number | null; longitude: number | null } | null;
}

function mapLease(c: Record<string, unknown>): Omit<DispatchLease, "intentId" | "attempts" | "maxAttempts"> {
  const delivery = (c.delivery_jsonb ?? null) as Record<string, unknown> | null;
  const shipping = (c.shipping_jsonb ?? null) as Record<string, unknown> | null;
  const originPresent = Boolean(c.origin_address);
  return {
    shipmentId: String(c.shipment_id),
    orderId: String(c.order_id),
    referenceId: String(c.reference_id),
    dispatchGeneration: Number(c.dispatch_generation),
    quoteId: c.quote_id ? String(c.quote_id) : null,
    weightGrams: c.weight_grams === null || c.weight_grams === undefined ? null : Number(c.weight_grams),
    checkoutRef: String(c.checkout_ref),
    customerName: c.customer_name ? String(c.customer_name) : null,
    customerPhone: c.customer_phone ? String(c.customer_phone) : null,
    delivery,
    shipping,
    lines: Array.isArray(c.lines_jsonb) ? c.lines_jsonb : [],
    courierCompany: c.courier_company ? String(c.courier_company) : null,
    courierServiceCode: c.courier_service_code ? String(c.courier_service_code) : null,
    courierServiceName: c.courier_service_name ? String(c.courier_service_name) : null,
    courierType: c.service_type ? String(c.service_type) : null,
    deliveryType: c.delivery_type ? String(c.delivery_type) : null,
    quotedOrigin: c.quoted_origin ?? null,
    origin: originPresent
      ? { contactName: String(c.origin_contact_name), contactPhone: String(c.origin_contact_phone), address: String(c.origin_address), postalCode: c.origin_postal_code ? String(c.origin_postal_code) : null, latitude: c.origin_latitude == null ? null : Number(c.origin_latitude), longitude: c.origin_longitude == null ? null : Number(c.origin_longitude) }
      : null,
  };
}

/**
 * Postgres.js-tag variant used inside PostgresOperations.fulfill, whose
 * transaction handle is a raw TransactionSql, not a drizzle Database.
 */
export async function markShipmentReadyForDispatchTx(tx: unknown, input: { orderId: string; weightGrams: number | null; actor: string }, now: string): Promise<void> {
  const run = (tx as { unsafe: (query: string, values?: unknown[]) => Promise<unknown[]> }).unsafe.bind(tx) as (query: string, values: unknown[]) => Promise<unknown[]>;
  await run("SELECT pg_advisory_xact_lock(hashtext('shipment-pilot-quota'))", []);
  await run("UPDATE shipments s SET status='ready', weight_grams=COALESCE($1,weight_grams), version=version+1, updated_at=$2::timestamptz WHERE order_id=$3 AND status IN ('not_ready','failed','held') AND provider_order_id IS NULL AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_intents i WHERE i.shipment_id=s.id AND (i.state IN ('leased','dispatched','unknown') OR (i.lease_version=1 AND i.state='pending' AND i.attempts>0) OR (i.generation=s.dispatch_generation AND (i.state<>'pending' OR i.reference_id<>s.reference_id)))) AND NOT EXISTS (SELECT 1 FROM shipment_dispatch_late_observations obs JOIN shipment_dispatch_intents prior ON prior.id=obs.intent_id WHERE prior.shipment_id=s.id)", [input.weightGrams, now, input.orderId]);
  await run("INSERT INTO shipment_dispatch_intents (id,shipment_id,generation,reference_id,state,attempts,max_attempts,created_at,updated_at) SELECT 'int_' || left(md5(s.id), 12) || '_g' || s.dispatch_generation, s.id, s.dispatch_generation, s.reference_id, 'pending', 0, 5, $2::timestamptz, $2::timestamptz FROM shipments s WHERE s.order_id=$1 AND s.status='ready' ON CONFLICT(shipment_id,generation) DO NOTHING", [input.orderId, now]);
}

/** postgres.js accepts plain arrays as parameters; typed helper keeps tsc happy. */
function sqlArray(values: string[]): string[] {
  return values;
}

function sanitizeRef(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
}

function sqlFraction(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}
