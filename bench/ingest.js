import { check } from "k6";
import http from "k6/http";

export const options = {
  vus: Number(__ENV.VUS ?? 50),
  duration: __ENV.DURATION ?? "15s",
};

export default function () {
  const key = `${__VU}-${__ITER}`;
  const res = http.post(
    "http://api:4500/events",
    JSON.stringify({ type: "order.paid", payload: { orderId: key } }),
    {
      headers: {
        authorization: "Bearer dev-key",
        "content-type": "application/json",
        "idempotency-key": key,
      },
    },
  );
  check(res, { created: (r) => r.status === 201 });
}
