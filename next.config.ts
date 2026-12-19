import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Without these two, `next dev` writes an AGENTS.md into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  logging: {
    incomingRequests: {
      // `next dev` prints every request with its query string. The OAuth callback URL carries the
      // authorization `code` and the `state`, so that one line is never printed. The other
      // requests (/, /api/quickbooks/connect) stay in the log.
      ignore: [/^\/api\/quickbooks\/callback/],
    },
  },
};

export default nextConfig;
