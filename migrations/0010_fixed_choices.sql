-- The person's answer to a detected recurring charge: fixed or not (docs/design/fixed-charge-confirmation.md).

CREATE TABLE fixed_choices (
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  merchant TEXT,
  currency TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('yes', 'no')),
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  PRIMARY KEY (space_id, id)
);
CREATE INDEX fixed_choices_seq ON fixed_choices (seq);
