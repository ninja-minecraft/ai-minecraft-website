CREATE TABLE IF NOT EXISTS energy_metrics (
  month TEXT PRIMARY KEY CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  source TEXT NOT NULL,
  timezone TEXT NOT NULL,
  tracking_started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  first_energy_event_at TEXT,
  last_energy_event_at TEXT,
  last_message_received_at TEXT,
  connection_state TEXT NOT NULL,
  received_energy_events INTEGER NOT NULL CHECK (received_energy_events >= 0),
  reported_kwh TEXT NOT NULL,
  coverage TEXT NOT NULL,
  full_month_total INTEGER NOT NULL CHECK (full_month_total = 0)
) STRICT;
