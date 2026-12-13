import { createServer } from "node:http";

// Deliveries seen per event id, so the bench can tell lost from duplicated.
const seen = new Map();

createServer((req, res) => {
  if (req.url === "/stats") {
    let deliveries = 0;
    for (const count of seen.values()) deliveries += count;
    res.end(JSON.stringify({ events: seen.size, deliveries }));
    return;
  }
  const id = req.headers["pombo-event-id"];
  seen.set(id, (seen.get(id) ?? 0) + 1);
  req.resume().on("end", () => res.end());
}).listen(8080);
