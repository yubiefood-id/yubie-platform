-- Additive only (COM-03). Stop and drain old dispatch, packing and requeue
-- writers before enabling the new worker. Existing intents stay lease version 1:
-- their send history is unknown, and the new worker must never replay them.
ALTER TABLE shipment_dispatch_intents
  ADD COLUMN lease_version INTEGER NOT NULL DEFAULT 1 CHECK (lease_version IN (1,2));

-- A provider-accepted order that our shipment no longer references. Each row is
-- evidence for reconciliation (a possible external booking under our unique
-- reference), never authority to overwrite the current shipment or its
-- accounting. An unresolved row holds worst-case pilot budget and blocks a new
-- dispatch for that shipment only; it never pauses unrelated shipments.
CREATE TABLE shipment_dispatch_late_observations (
  intent_id TEXT NOT NULL REFERENCES shipment_dispatch_intents(id),
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  provider_order_id TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  price_idr INTEGER CHECK (price_idr IS NULL OR price_idr >= 0),
  observed_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  PRIMARY KEY (intent_id, attempts, provider_order_id)
);
