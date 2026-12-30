import type { NextConfig } from "next";
// Old addresses, in bookmarks and in emails that were already sent, lead to the new places. Not permanent, so a browser never keeps them for good.
const moved = { "/review": "/approvals", "/invitations": "/settings/people?tab=invitations", "/imports": "/settings/import", "/jobs": "/settings/email", "/audit": "/settings/audit", "/backups": "/settings/backup", "/settings": "/settings/profile" };
const config: NextConfig = {
  output: "standalone", serverExternalPackages: ["@aws-sdk/client-scheduler"], outputFileTracingRoot: process.cwd(),
  redirects: async () => Object.entries(moved).map(([source, destination]) => ({ source, destination, permanent: false })),
};
export default config;
