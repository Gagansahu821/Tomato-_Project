CREATE TABLE offers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL REFERENCES orders(id),
  rider_id     uuid NOT NULL REFERENCES users(id),
  status       text NOT NULL DEFAULT 'PENDING'
               CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','DECLINED','CANCELLED')),
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);

-- THE double-assignment guard: at most one live offer/assignment per order.
CREATE UNIQUE INDEX offers_one_active_per_order
  ON offers(order_id) WHERE status IN ('PENDING','ACCEPTED');

CREATE INDEX offers_rider_pending_idx ON offers(rider_id) WHERE status = 'PENDING';
CREATE INDEX offers_order_idx ON offers(order_id, created_at);