import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: { inlineCss: true },
  allowedDevOrigins: ["*.trycloudflare.com", "*.loca.lt", "*.lhr.life"],
};

export default nextConfig;
