-- Additive only. Stop and drain old dispatch, packing and requeue writers
-- before enabling the new worker. Existing leases are version 1: their
-- send history is unknown, and the new worker must not replay them.
ALTER TABLE shipment_dispatch_intents
  ADD COLUMN lease_version INTEGER NOT NULL DEFAULT 1 CHECK (lease_version IN (1,2));

-- A late success for a superseded attempt is evidence for reconciliation,
-- never authority to overwrite the current shipment or its accounting.
CREATE TABLE shipment_dispatch_late_observations (
  intent_id TEXT NOT NULL REFERENCES shipment_dispatch_intents(id),
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  provider_order_id TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  price_idr INTEGER CHECK (price_idr >= 0),
  observed_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (intent_id, attempts, provider_order_id)
);
