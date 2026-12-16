-- Automatic vendor and liability payouts are always executed by Circle's
-- Developer-Controlled Wallets. Funding/inflow methods are configured separately.
ALTER TABLE account_liabilities
  ALTER COLUMN preferred_payment_rail SET DEFAULT 'CIRCLE_DEVELOPER_CONTROLLED';
UPDATE account_liabilities
  SET preferred_payment_rail = 'CIRCLE_DEVELOPER_CONTROLLED'
  WHERE preferred_payment_rail IS DISTINCT FROM 'CIRCLE_DEVELOPER_CONTROLLED';

ALTER TABLE vendor_master_registry
  ALTER COLUMN payout_rail SET DEFAULT 'CIRCLE_DEVELOPER_CONTROLLED';
UPDATE vendor_master_registry
  SET payout_rail = 'CIRCLE_DEVELOPER_CONTROLLED'
  WHERE payout_rail IS DISTINCT FROM 'CIRCLE_DEVELOPER_CONTROLLED';

ALTER TABLE vendor_payment_preferences
  ALTER COLUMN preferred_rail SET DEFAULT 'CIRCLE_DEVELOPER_CONTROLLED';
UPDATE vendor_payment_preferences
  SET preferred_rail = 'CIRCLE_DEVELOPER_CONTROLLED'
  WHERE preferred_rail IS DISTINCT FROM 'CIRCLE_DEVELOPER_CONTROLLED';
