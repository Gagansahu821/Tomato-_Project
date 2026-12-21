CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role        text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  name        text NOT NULL,
  lat         double precision,
  lng         double precision,
  capacity    int NOT NULL DEFAULT 2,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id      uuid NOT NULL REFERENCES users(id),
  restaurant_id    uuid NOT NULL REFERENCES users(id),
  rider_id         uuid REFERENCES users(id),
  status           text NOT NULL DEFAULT 'PLACED'
                   CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status   text NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING','PAID')),
  items            jsonb NOT NULL,
  total            numeric(12,2) NOT NULL,
  delivery_lat     double precision NOT NULL,
  delivery_lng     double precision NOT NULL,
  idempotency_key  text NOT NULL,
  request_hash     text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);
CREATE INDEX orders_status_idx ON orders(status);
CREATE INDEX orders_rider_idx ON orders(rider_id) WHERE rider_id IS NOT NULL;

-- Audit trail. Day 4 AI support reads this to explain delays.
CREATE TABLE order_events (
  id           bigserial PRIMARY KEY,
  order_id     uuid NOT NULL REFERENCES orders(id),
  type         text NOT NULL,
  from_status  text,
  to_status    text,
  actor_id     uuid,
  data         jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events(order_id, created_at);