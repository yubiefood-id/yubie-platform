import { createHash, timingSafeEqual } from "node:crypto";
import {
  canTransitionOrder,
  canTransitionPayment,
  err,
  ok,
  orderStatusForPayment,
  type AppError,
  type OrderRecord,
  type PaymentEventRecord,
  type PaymentProviderKind,
  type PaymentRecord,
  type PaymentStatus,
  type UseCaseResult,
} from "@yubie/domain";
import type { AuditRepository, Clock, IdGenerator, InventoryRepository, OrderRepository, OutboxRepository, PaymentEventRepository, PaymentRepository, PromotionRepository, TransactionManager, TransactionalRepositories } from "../ports.js";
import { settlePromotionForPayment } from "./verified-promotions.js";

/** Constant-time comparison for the Xendit x-callback-token. */
export function tokensMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  // UTF-16LE preserves exact JS string code units, including lone surrogates.
  // Equal code-unit lengths always produce equal byte lengths for the comparison.
  return timingSafeEqual(Buffer.from(a, "utf16le"), Buffer.from(b, "utf16le"));
}

/** What a verified-but-out-of-order event did to durable state. */
export type PaymentTransitionEffect = "applied" | "already_applied" | "stale";

function requireWrite(result: UseCaseResult<unknown>): void {
  if (!result.ok) throw new Error("Payment transition persistence unavailable");
}

/**
 * Applies a verified payment status to the payment + order records under an
 * explicit payment state machine: terminal states are sticky, so a late
 * expired/cancelled delivery can never overwrite an authoritative success
 * (and vice versa). On success the order's reservations are CONSUMED (never
 * re-deducted); on cancellation they are RELEASED back to sellable stock.
 * Callers must invoke this inside a transaction with the payment row locked
 * so state, audit, outbox and inventory effects commit together.
 */
export async function applyPaymentStatus(
  deps: { orders: OrderRepository; payments: PaymentRepository; paymentEvents: PaymentEventRepository; audit?: AuditRepository; outbox?: OutboxRepository; inventory?: InventoryRepository; promotions?: PromotionRepository; shipments?: { ensureForPaidOrder(input: { orderId: string; checkoutRef: string; shipping: import("@yubie/domain").OrderShipping | null; currency: string }, now: string): Promise<"created" | "existing" | "skipped"> }; clock: Clock; ids: IdGenerator; actor?: string },
  payment: PaymentRecord,
  order: OrderRecord,
  status: PaymentStatus,
): Promise<PaymentTransitionEffect> {
  const now = deps.clock.now();
  if (payment.status === status) return "already_applied";
  if (!canTransitionPayment(payment.status, status)) return "stale";

  requireWrite(await deps.payments.save({ ...payment, status, updatedAt: now }));

  const targetOrderStatus = orderStatusForPayment(status);
  if (targetOrderStatus !== null && order.status !== targetOrderStatus && canTransitionOrder(order.status, targetOrderStatus)) {
    requireWrite(await deps.orders.save({ ...order, status: targetOrderStatus, updatedAt: now }));
    if (deps.audit) {
      requireWrite(await deps.audit.append({ action: `order.${targetOrderStatus}`, resourceType: "order", resourceId: order.id, actor: deps.actor ?? "payment-webhook", occurredAt: now }));
    }
    if (deps.outbox) {
      requireWrite(await deps.outbox.enqueue({
        eventType: `order.${targetOrderStatus}`,
        aggregateType: "order",
        aggregateId: order.id,
        dedupeKey: `order:${targetOrderStatus}:${order.id}`,
        payloadJson: JSON.stringify({ orderId: order.id, paymentId: payment.id, paymentStatus: status }),
        availableAt: now,
      }));
    }
  }

  if (deps.inventory) {
    if (status === "succeeded" || status === "refunded") {
      // Confirmed payment consumes the reservation lifecycle; quantity was
      // already deducted at reserve time and is never touched again.
      requireWrite(await deps.inventory.consumeForOrder(order.id, now));
    } else if (targetOrderStatus === "cancelled") {
      requireWrite(await deps.inventory.releaseForOrder(order.id, `payment_${status}`, now));
    }
  }
  // ADR-014 step 5: only the authoritative success makes fulfilment
  // eligible; shipment creation is idempotent so duplicate paid callbacks can
  // never open a second dispatch intent.
  if (status === "succeeded" && deps.shipments) {
    await deps.shipments.ensureForPaidOrder({ orderId: order.id, checkoutRef: order.checkoutRef, shipping: order.shipping, currency: order.currency }, now);
  }
  await settlePromotionForPayment(deps, order.id, status, now);
  return "applied";
}

export interface XenditWebhookData {
  payment_session_id?: unknown;
  reference_id?: unknown;
  currency?: unknown;
  amount?: unknown;
  status?: unknown;
  payment_id?: unknown;
  payment_request_id?: unknown;
}

export interface XenditWebhookPayload {
  event?: unknown;
  /** Business id of the Xendit account — validated against configuration. */
  business_id?: unknown;
  /** Delivery-attempt timestamp (ISO 8601). */
  created?: unknown;
  data?: XenditWebhookData;
}

export type WebhookOutcome =
  | { result: "applied"; paymentStatus: PaymentStatus }
  | { result: "duplicate" }
  | { result: "stale"; paymentStatus: PaymentStatus }
  | { result: "ignored"; reason: "unknown_event" }
  | { result: "rejected"; code: WebhookRejectCode; status: 400 | 401 | 403 | 404 | 409 };

export type WebhookRejectCode =
  | "invalid_callback_token"
  | "invalid_payload"
  | "business_mismatch"
  | "unknown_reference"
  | "unknown_payment_session"
  | "amount_mismatch";

/**
 * Official payment-session webhook events (docs.xendit.co, verified 2026-10).
 * COMPLETED is the only paid transition; EXPIRED is the terminal failure for
 * an unpaid hosted-checkout session. There is no session-level "failed" event
 * — failed attempts stay retryable inside an ACTIVE session.
 */
const EVENT_STATUS: Record<string, PaymentStatus> = {
  "payment_session.completed": "succeeded",
  "payment_session.expired": "expired",
};

/** Session status each event must report (when the field is present). */
const EVENT_SESSION_STATUS: Record<string, string> = {
  "payment_session.completed": "COMPLETED",
  "payment_session.expired": "EXPIRED",
};

const PROVIDER: PaymentProviderKind = "xendit";
const INBOX_PROVIDER = "xendit_payment_session";

/** Signals a rejection from inside the transaction; rolls back every write. */
class WebhookRejection extends Error {
  constructor(readonly outcome: Extract<WebhookOutcome, { result: "rejected" }>) {
    super(outcome.code);
  }
}

export interface ProcessPaymentWebhookDeps {
  tx: TransactionManager;
  clock: Clock;
  ids: IdGenerator;
}

/**
 * Xendit payment-session webhook processing (AGENTS.md §5 inbound pattern):
 * token -> shape -> event -> business_id are verified OUTSIDE the
 * transaction; then ONE transaction does inbox insert + row-locked loads +
 * amount check + idempotent event insert + guarded state transition +
 * inventory consume/release + audit + outbox and commits. A crash before
 * COMMIT leaves no trace, so the provider's redelivery reprocesses cleanly;
 * a redelivery after COMMIT is a duplicate with zero re-effects. A payment is
 * NEVER marked paid from a browser redirect — only this path (or the explicit
 * provider poll) may transition it.
 */
export async function processPaymentWebhook(
  input: { callbackToken: string | null; expectedToken: string; expectedBusinessId: string | null; payload: unknown },
  deps: ProcessPaymentWebhookDeps,
): Promise<WebhookOutcome> {
  if (!input.callbackToken || !tokensMatch(input.callbackToken, input.expectedToken)) {
    return { result: "rejected", code: "invalid_callback_token", status: 401 };
  }

  const payload = (input.payload ?? {}) as XenditWebhookPayload;
  const event = typeof payload.event === "string" ? payload.event : null;
  const data = payload.data;
  if (!data) return { result: "rejected", code: "invalid_payload", status: 400 };
  const providerSessionId = typeof data.payment_session_id === "string" ? data.payment_session_id : null;
  const referenceId = typeof data.reference_id === "string" ? data.reference_id : null;
  if (!event || !providerSessionId || !referenceId) {
    return { result: "rejected", code: "invalid_payload", status: 400 };
  }

  // ADR-012 §5: the delivery must come from OUR Xendit business. A webhook
  // with the correct callback token but a foreign business_id is rejected.
  const businessId = typeof payload.business_id === "string" ? payload.business_id : null;
  if (!input.expectedBusinessId || !businessId || businessId !== input.expectedBusinessId) {
    return { result: "rejected", code: "business_mismatch", status: 403 };
  }

  const paymentStatus = EVENT_STATUS[event] ?? null;
  if (!paymentStatus) return { result: "ignored", reason: "unknown_event" };

  // When the session status is present it must agree with the event name.
  const expectedSessionStatus = EVENT_SESSION_STATUS[event];
  if (typeof data.status === "string" && data.status !== expectedSessionStatus) {
    return { result: "rejected", code: "invalid_payload", status: 400 };
  }

  // Redelivery identity: the session + event. Official payment-session
  // webhooks carry no top-level delivery id, and a per-send timestamp is NOT
  // stable across redeliveries — using it would let a redelivery masquerade
  // as a first delivery.
  const deliveryId = `${providerSessionId}:${event}`;
  const payloadHash = createHash("sha256").update(JSON.stringify(input.payload ?? {})).digest("hex");

  try {
    return await deps.tx.run("payment.webhook", async (repos: TransactionalRepositories) => {
      const orderResult = await repos.orders.findByCheckoutRef(referenceId);
      if (!orderResult.ok || !orderResult.value) throw new WebhookRejection({ result: "rejected", code: "unknown_reference", status: 404 });
      const order = orderResult.value;

      let payment: PaymentRecord | null = null;
      const bySession = await repos.payments.findByProviderSession(PROVIDER, providerSessionId);
      if (bySession.ok && bySession.value && bySession.value.orderId === order.id) {
        payment = bySession.value;
      } else {
        // Orphan-session landing: the provider created a session under this
        // checkoutRef but the local attach never happened (ambiguous create /
        // attach failure). Attach by reference — this delivery is already
        // authenticated (callback token + business id) and amount-checked
        // below, so a paid or expired orphan resolves to a real transition
        // instead of a 404.
        const intents = await repos.payments.findByOrderId(order.id);
        const intent = intents.ok ? intents.value.find((candidate) => candidate.providerSessionId === null) ?? null : null;
        if (!intent) throw new WebhookRejection({ result: "rejected", code: "unknown_payment_session", status: 404 });
        payment = intent;
      }

      // Serialize concurrent webhook/poll transitions on the payment row.
      const locked = await repos.payments.lockById(payment.id);
      if (!locked.ok || !locked.value) {
        throw new WebhookRejection({ result: "rejected", code: "unknown_payment_session", status: 404 });
      }
      let lockedPayment = locked.value;
      // Another callback may have attached and settled this orphan while we
      // waited. Never write the candidate snapshot read before the row lock.
      if (lockedPayment.providerSessionId && lockedPayment.providerSessionId !== providerSessionId) {
        throw new WebhookRejection({ result: "rejected", code: "unknown_payment_session", status: 404 });
      }
      if (!lockedPayment.providerSessionId) {
        lockedPayment = { ...lockedPayment, providerSessionId, reconciliationState: "reconciled_by_webhook" };
        requireWrite(await repos.payments.save(lockedPayment));
      }
      const freshOrder = await repos.orders.findById(order.id);
      if (!freshOrder.ok || !freshOrder.value) throw new Error("Payment order persistence unavailable");

      // Only a COMPLETED event asserts captured money. Expiry deliveries
      // describe an unpaid session and may omit amount/currency, so the
      // amount check applies to completions only.
      if (event === "payment_session.completed") {
        const amount = typeof data.amount === "string" ? Number(data.amount) : data.amount;
        if (data.currency !== "IDR" || typeof amount !== "number" || !Number.isFinite(amount) || Math.round(amount) !== order.totalAmount) {
          throw new WebhookRejection({ result: "rejected", code: "amount_mismatch", status: 409 });
        }
      }

      const inboxAppend = await repos.inbox.recordProcessed({
        provider: INBOX_PROVIDER,
        deliveryId,
        payloadHash,
        eventType: event,
        receivedAt: deps.clock.now(),
      });
      if (!inboxAppend.ok || inboxAppend.value === "duplicate") return { result: "duplicate" } as WebhookOutcome;

      const appended = await repos.paymentEvents.recordOnce({
        id: `pev_${deps.ids.nextId()}`,
        paymentId: lockedPayment.id,
        dedupeKey: `${PROVIDER}:${deliveryId}`,
        event,
        outcome: "applied",
        receivedAt: deps.clock.now(),
      } satisfies PaymentEventRecord);
      if (!appended.ok || appended.value === "duplicate") return { result: "duplicate" } as WebhookOutcome;

      const effect = await applyPaymentStatus({ ...repos, clock: deps.clock, ids: deps.ids }, lockedPayment, freshOrder.value, paymentStatus);
      if (effect === "stale") {
        // Genuinely new delivery, but the payment already holds an
        // authoritative terminal state: record the event, change nothing.
        return { result: "stale", paymentStatus: lockedPayment.status } as WebhookOutcome;
      }
      return { result: "applied", paymentStatus } as WebhookOutcome;
    });
  } catch (error) {
    if (error instanceof WebhookRejection) return error.outcome;
    throw error;
  }
}

export function webhookError(error: WebhookRejectCode): AppError {
  const messages: Record<WebhookRejectCode, string> = {
    invalid_callback_token: "Xendit callback token verification failed.",
    invalid_payload: "Webhook payload did not match the expected payment-session shape.",
    business_mismatch: "Webhook business_id does not match the configured Xendit business.",
    unknown_reference: "Webhook reference_id does not match a known order.",
    unknown_payment_session: "Webhook payment_session_id does not match a known payment.",
    amount_mismatch: "Webhook amount or currency does not match the order total.",
  };
  const code = error === "invalid_callback_token" ? "unauthorized" : error === "business_mismatch" ? "forbidden" : error === "amount_mismatch" ? "conflict" : error === "invalid_payload" ? "validation" : "not_found";
  return { code, message: messages[error], retryable: false, requestId: "webhook" };
}

export { ok, err };
