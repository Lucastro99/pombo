import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In production the API serves the built app on the same origin, so requests
// use relative URLs. The dev server proxies those same paths to a local API.
const api = "http://127.0.0.1:4500";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 4510,
    host: true,
    proxy: { "/deliveries": api, "/endpoints": api, "/events": api },
  },
});
