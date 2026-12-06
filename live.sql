CREATE TABLE IF NOT EXISTS live_broadcast (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  video_id TEXT NOT NULL CHECK (length(video_id) = 11),
  broadcast_id TEXT NOT NULL CHECK (length(broadcast_id) = 11),
  lifecycle_status TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
