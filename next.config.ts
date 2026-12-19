import type { NextConfig } from "next";
const config: NextConfig = { output: "standalone", serverExternalPackages: ["@aws-sdk/client-scheduler"], outputFileTracingRoot: process.cwd() };
export default config;
