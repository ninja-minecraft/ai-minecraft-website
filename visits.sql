CREATE TABLE IF NOT EXISTS visit_counts (
  day TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('youtube', 'other')),
  visits INTEGER NOT NULL CHECK (visits >= 0),
  PRIMARY KEY (day, source)
) STRICT;
