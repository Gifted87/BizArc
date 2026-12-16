ALTER TABLE treasury_accounts
    ADD COLUMN IF NOT EXISTS circle_wallet_id VARCHAR(128);

CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_accounts_circle_wallet_id
    ON treasury_accounts(circle_wallet_id)
    WHERE circle_wallet_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tenant_circle_wallet_sets (
    company_id VARCHAR(64) PRIMARY KEY,
    wallet_set_id VARCHAR(128) NOT NULL UNIQUE,
    blockchain VARCHAR(32) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
