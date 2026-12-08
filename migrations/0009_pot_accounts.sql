-- A savings pot in several accounts (docs/design/pot-accounts.md). Only new columns: no rebuild.

ALTER TABLE pots ADD COLUMN account_ids TEXT;
ALTER TABLE transactions ADD COLUMN pot_account_id TEXT;
