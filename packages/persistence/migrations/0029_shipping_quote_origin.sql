-- Existing bookings and quotes used postcodes. Leave their snapshots unset.
ALTER TABLE shipping_quotes ADD COLUMN IF NOT EXISTS quoted_origin jsonb;
