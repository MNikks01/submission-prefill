CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One customer submission a broker received by email. The row doubles as the extraction job.
-- fields holds the current values (extracted, then corrected by the reviewer); extracted keeps what the extractor
-- returned, with the source phrase for each value, so corrections can be measured.
CREATE TABLE submissions (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  external_id   text NOT NULL,
  sender        text NOT NULL,
  subject       text NOT NULL DEFAULT '',
  body          text NOT NULL,
  received_at   timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'review', 'approved', 'failed')),
  line          text CHECK (line IN ('motor', 'sme_fire')),
  fields        jsonb NOT NULL DEFAULT '{}',
  extracted     jsonb,
  extractor     text CHECK (extractor IN ('claude', 'rules')),
  note          text,
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  error         text,
  approved_by   text,
  approved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- A forwarder redelivering the same message is acknowledged and ignored.
  UNIQUE (api_key_id, external_id)
);
CREATE INDEX submissions_queued_idx ON submissions (run_after) WHERE status = 'queued';
CREATE INDEX submissions_running_idx ON submissions (locked_until) WHERE status = 'running';
CREATE INDEX submissions_owner_idx ON submissions (api_key_id, status, id DESC);

CREATE TABLE attachments (
  id             bigserial PRIMARY KEY,
  submission_id  bigint NOT NULL REFERENCES submissions(id),
  name           text NOT NULL,
  media_type     text NOT NULL,
  data           bytea NOT NULL,
  size_bytes     int NOT NULL
);
CREATE INDEX attachments_submission_idx ON attachments (submission_id);

-- One row per field a reviewer changed: what the extractor said and what the reviewer settled on.
CREATE TABLE field_edits (
  submission_id  bigint NOT NULL REFERENCES submissions(id),
  field          text NOT NULL,
  extracted      text,
  final          text,
  edited_by      text NOT NULL,
  edited_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (submission_id, field)
);

-- How one insurer's quote form names and formats each field, per line.
CREATE TABLE insurers (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  name        text NOT NULL,
  line        text NOT NULL CHECK (line IN ('motor', 'sme_fire')),
  mapping     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, name, line)
);
