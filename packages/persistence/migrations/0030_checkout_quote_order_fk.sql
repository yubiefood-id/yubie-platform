-- Checkout claims its quote before inserting the order in the same transaction.
-- Preserve referential integrity at commit while allowing that write ordering.
ALTER TABLE shipping_quotes
  ALTER CONSTRAINT shipping_quotes_order_id_fkey DEFERRABLE INITIALLY DEFERRED;
