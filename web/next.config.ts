import type { NextConfig } from "next";
import { KIOSK_ORIGINS } from "./lib/kioskEmbed";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Only the laser PC's kiosk may frame the site, and only /kiosk-edit (its Edit tab).
  async headers() {
    return [
      { source: "/kiosk-edit", headers: [{ key: "Content-Security-Policy", value: `frame-ancestors ${KIOSK_ORIGINS.join(" ")}` }] },
      { source: "/((?!kiosk-edit).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
    ];
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
