-- D1 schema for the pack metrics Worker: one row per day and count name. Nothing identifies a sender.
CREATE TABLE IF NOT EXISTS daily_counts (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  total INTEGER NOT NULL,
  reports INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);
