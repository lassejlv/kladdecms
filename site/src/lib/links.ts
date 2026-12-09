export const APP_URL = "https://app.kladdecms.com";
export const SIGN_UP_URL = `${APP_URL}/sign-in?mode=sign-up`;
export const BILLING_URL = `${APP_URL}/settings?tab=billing`;
export const MCP_URL = `${APP_URL}/mcp`;
export const REPO_URL = "https://github.com/lassejlv/kladdecms";
export const DOCS_URL = `${REPO_URL}#readme`;
export const SELF_HOST_URL = `${REPO_URL}#fresh-install-in-another-account`;
/** Deploy to Cloudflare: copies the repo to the visitor's GitHub, creates D1 and R2, and deploys wrangler.jsonc. */
export const DEPLOY_URL = `https://deploy.workers.cloudflare.com/?url=${REPO_URL}`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
