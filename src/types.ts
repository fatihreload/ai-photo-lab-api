/** Cloudflare bindings used by the Hybrid AI Photo Lab Worker. */
export interface Env {
  AI: Ai;
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  /** Set with `wrangler secret put API_TOKEN`; never put this value in source control. */
  API_TOKEN?: string;
  /** Optional KV namespace binding named AI_BUDGET, used to cap paid RMBG calls. */
  AI_BUDGET?: KVNamespace;
  /** Must be exactly "true" to enable paid Bria background removal. */
  ENABLE_PAID_BACKGROUND_REMOVAL?: string;
  /** Maximum Bria background-removal calls per UTC day; default is zero (disabled). */
  PAID_IMAGE_DAILY_LIMIT?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
