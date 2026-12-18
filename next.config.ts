import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Without these two, `next dev` writes an AGENTS.md into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
