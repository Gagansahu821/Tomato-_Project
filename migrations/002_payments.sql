-- One row per processed provider event. The PRIMARY KEY on id is the replay guard.
CREATE TABLE payment_events (
  id          text PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  amount      numeric(12,2) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_events_order_idx ON payment_events(order_id);