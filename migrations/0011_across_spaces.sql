-- Money that crosses spaces (docs/adr/0009-money-across-spaces.md): a movement paid with an
-- account of another space, and a shared income line that is one member's contribution.

ALTER TABLE transactions ADD COLUMN account_space_id TEXT;
ALTER TABLE plan_lines ADD COLUMN member_id TEXT;
