import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  // SPAM-mode build (scripts/build_spam.sh sets NEXT_PUBLIC_SITE=spam) is served at /spam.
  basePath: process.env.NEXT_PUBLIC_SITE === "spam" ? "/spam" : "/unicorn",
  images: { unoptimized: true },
};

export default nextConfig;
