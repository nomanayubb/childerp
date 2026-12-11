import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a test build go to its own folder (NEXT_DIST_DIR) without disturbing a running production server.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // The server image (Dockerfile) sets BUILD_STANDALONE=1 to get a small, self-contained server.
  // Normal local builds keep the default so `npm start` keeps working.
  ...(process.env.BUILD_STANDALONE ? { output: "standalone" as const } : {}),
  // Every page here shows live, per-user data, so Cache Components (which
  // requires Suspense around all dynamic data) is intentionally left off.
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
