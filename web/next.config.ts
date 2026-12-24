import type { NextConfig } from "next";

const common: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  images: { unoptimized: true },
};

/** Files named *.server.tsx belong to the app with an API, *.demo.tsx to the static demo. */
const server: NextConfig = {
  ...common,
  output: "standalone",
  env: { NEXT_PUBLIC_DEMO: "" }, // known at build time, so the demo's code is left out
  pageExtensions: ["server.tsx", "server.ts", "tsx", "ts"],
  // The Content-Security-Policy is set per request in middleware.server.ts.
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    },
  ],
};

/** Built by scripts/demo.mjs, which sets these variables. */
const demo: NextConfig = {
  ...common,
  output: "export",
  pageExtensions: ["demo.tsx", "tsx", "ts"],
  basePath: process.env.NEXT_PUBLIC_BASE_PATH,
  trailingSlash: true,
  generateBuildId: () => process.env.NEXT_PUBLIC_DEMO!,
};

export default process.env.NEXT_PUBLIC_DEMO ? demo : server;
