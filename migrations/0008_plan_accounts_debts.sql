-- Monthly plan, yearly expenses, real accounts, card cycles and debts
-- (docs/design/plan-accounts-debts.md). Only new columns and tables: no rebuild.

ALTER TABLE accounts ADD COLUMN kind TEXT;
ALTER TABLE accounts ADD COLUMN owner TEXT;
ALTER TABLE accounts ADD COLUMN note TEXT;
ALTER TABLE accounts ADD COLUMN currency TEXT;
ALTER TABLE accounts ADD COLUMN balances TEXT;
ALTER TABLE accounts ADD COLUMN balance_on TEXT;
ALTER TABLE accounts ADD COLUMN closing_day INTEGER;
ALTER TABLE accounts ADD COLUMN due_day INTEGER;
ALTER TABLE accounts ADD COLUMN rate_bp INTEGER;
ALTER TABLE accounts ADD COLUMN payment_minor INTEGER;
ALTER TABLE accounts ADD COLUMN extra_minor INTEGER;

ALTER TABLE pots ADD COLUMN account_id TEXT;

CREATE TABLE plan_lines (
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  month TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  priority INTEGER,
  owner TEXT,
  category_ids TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  PRIMARY KEY (space_id, id)
);
CREATE INDEX plan_lines_seq ON plan_lines (seq);

CREATE TABLE yearly_expenses (
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  month_of_year INTEGER NOT NULL,
  owner TEXT,
  category_ids TEXT,
  paid_year INTEGER,
  note TEXT,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  PRIMARY KEY (space_id, id)
);
CREATE INDEX yearly_expenses_seq ON yearly_expenses (seq);
