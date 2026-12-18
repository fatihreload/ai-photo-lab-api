/**
 * Fati-X Foto Hybrid AI API
 * Chat + photo analysis/editing with explicit paid-operation safeguards.
 */
import { Env, ChatMessage } from "./types";

const CHAT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const VISION_MODEL = "@cf/qwen/qwen3.8-27b";
const EDIT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const RMBG_MODEL = "bria/rmbg-3.0";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BASE64 = 7 * 1024 * 1024;

const SYSTEM_PROMPT =
  "You are a helpful, friendly assistant. Provide concise and accurate responses in the user's language.";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

function json(data: unknown, status = 200, extra: HeadersInit = {}): Response {
  return Response.json(data, { status, headers: { ...corsHeaders, ...extra } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if (url.pathname === "/" || !url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, service: "ai-photo-lab-api", photoApi: true, authRequired: true });
    }
    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      return handleChatRequest(request, env);
    }
    if (url.pathname === "/api/photo") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      return handlePhotoRequest(request, env);
    }
    return json({ error: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

async function readJsonLimited(request: Request): Promise<any> {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, "Ukuran permintaan terlalu besar. Maksimum 8 MB.");
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) throw new HttpError(413, "Ukuran permintaan terlalu besar. Maksimum 8 MB.");
  try { return JSON.parse(raw); } catch { throw new HttpError(400, "JSON request tidak valid."); }
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function requireAppToken(request: Request, env: Env): void {
  if (!env.API_TOKEN) throw new HttpError(503, "API belum dikonfigurasi. Admin perlu mengatur secret API_TOKEN di Cloudflare.");
  const supplied = request.headers.get("authorization") || "";
  if (supplied !== `Bearer ${env.API_TOKEN}`) throw new HttpError(401, "Token API tidak valid. Periksa API SETTINGS.");
}

function decodeBase64Image(value: string): Uint8Array {
  const clean = value.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").replace(/\s/g, "");
  if (!clean || clean.length > MAX_IMAGE_BASE64) throw new HttpError(413, "Data foto kosong atau terlalu besar (maksimum sekitar 5 MB). Kurangi ukuran foto.");
  try {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch { throw new HttpError(400, "Format Base64 foto tidak valid."); }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

async function reservePaidBackgroundRemoval(env: Env): Promise<{ day: string; used: number; limit: number }> {
  const limit = Math.max(0, Math.min(100, Number(env.PAID_IMAGE_DAILY_LIMIT || 0)));
  if (!env.AI_BUDGET || limit < 1 || env.ENABLE_PAID_BACKGROUND_REMOVAL !== "true") {
    throw new HttpError(402, "AI Background Removal online adalah fitur berbayar ($0.018 per gambar). Belum diaktifkan oleh admin. Gunakan Offline Background Removal atau aktifkan kuota berbayar di server.");
  }
  const day = new Date().toISOString().slice(0, 10);
  const key = `bria-rmbg:${day}`;
  const used = Number(await env.AI_BUDGET.get(key) || 0);
  if (used >= limit) throw new HttpError(429, `Batas AI Background Removal harian tercapai (${used}/${limit}). Coba lagi besok.`);
  // KV is a conservative usage guard for low-volume personal testing. It is not a transactional billing ledger.
  await env.AI_BUDGET.put(key, String(used + 1), { expirationTtl: 60 * 60 * 48 });
  return { day, used: used + 1, limit };
}

async function handlePhotoRequest(request: Request, env: Env): Promise<Response> {
  try {
    requireAppToken(request, env);
    const body = await readJsonLimited(request);
    const operation = String(body.operation || "").toLowerCase();
    const prompt = String(body.prompt || "").trim().slice(0, 1200);
    const encoded = String(body.image || "");
    const mime = String(body.image_mime_type || "image/jpeg").toLowerCase();
    if (!encoded) throw new HttpError(400, "Foto wajib dikirim.");
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw new HttpError(415, "Format foto harus JPEG, PNG, atau WebP.");
    const imageBytes = decodeBase64Image(encoded);

    if (operation === "background_remove") {
      const usage = await reservePaidBackgroundRemoval(env);
      const result: any = await env.AI.run(RMBG_MODEL, {
        image: `data:${mime};base64,${encoded.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "")}`,
        preserve_alpha: true,
      });
      const resultUrl = result?.image || result?.result?.image;
      if (typeof resultUrl !== "string" || !resultUrl.startsWith("https://")) {
        throw new HttpError(502, "Model penghapus latar tidak mengembalikan URL hasil yang valid.");
      }
      const imageResponse = await fetch(resultUrl);
      if (!imageResponse.ok) throw new HttpError(502, "Tidak dapat mengambil hasil PNG dari penyedia AI.");
      const output = new Uint8Array(await imageResponse.arrayBuffer());
      return json({ image_base64: bytesToBase64(output), image_mime_type: "image/png", operation, billing: { paid: true, provider: "Bria RMBG 3.0", estimatedUsd: 0.018, dailyCount: usage.used, dailyLimit: usage.limit } });
    }

    if (operation === "analyze") {
      const dataUri = `data:${mime};base64,${encoded.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "")}`;
      const result: any = await env.AI.run(VISION_MODEL, {
        messages: [{ role: "user", content: [
          { type: "text", text: prompt || "Jelaskan isi foto ini secara ringkas dalam bahasa Indonesia." },
          { type: "image_url", image_url: { url: dataUri } },
        ] }],
        max_tokens: 700,
      });
      return json({ operation, text: result?.response || result?.result?.response || result?.choices?.[0]?.message?.content || JSON.stringify(result), billing: { paidModel: false, note: "Menggunakan alokasi Neurons Workers AI; kuota gratis harian berlaku." } });
    }

    const operationPrompts: Record<string, string> = {
      object_remove: "Edit the reference photo. Remove only the object described by the user and naturally reconstruct the background. Preserve the rest of the photo, subject identity, framing, and lighting.",
      generative_fill: "Edit the reference photo according to the user's generative fill instruction. Keep unmentioned areas as close to the original as possible.",
      portrait: "Enhance this portrait naturally. Preserve identity, facial features, skin texture, and composition. Avoid plastic skin or exaggerated changes.",
      upscale: "Improve clarity and fine detail while preserving the original composition, identity, and colors. Do not invent text or objects.",
      background_replace: "Replace only the background as requested. Preserve the main subject, pose, proportions, and edges as faithfully as possible.",
      restore: "Restore this photo conservatively: reduce visible damage and noise, improve clarity, and preserve original identity, details, and composition.",
      generate: "Create a polished image based on the user's description.",
    };
    if (!(operation in operationPrompts)) throw new HttpError(400, "Operasi AI tidak dikenal.");
    if (["object_remove", "generative_fill", "background_replace", "generate"].includes(operation) && !prompt) {
      throw new HttpError(400, "Tuliskan instruksi pengeditan terlebih dahulu.");
    }

    // FLUX.2 Klein accepts reference images below 512x512. The Android client prepares a bounded preview.
    const form = new FormData();
    form.append("prompt", `${operationPrompts[operation]}\nUser instruction: ${prompt || "Apply a subtle, natural improvement."}`);
    form.append("input_image_0", new Blob([imageBytes], { type: mime }), "input.jpg");
    form.append("width", "1024");
    form.append("height", "1024");
    const serialized = new Response(form);
    const contentType = serialized.headers.get("content-type");
    if (!serialized.body || !contentType) throw new HttpError(500, "Tidak dapat menyiapkan data gambar untuk model.");
    const result: any = await env.AI.run(EDIT_MODEL, { multipart: { body: serialized.body, contentType } });
    const outputImage = result?.image || result?.result?.image;
    if (typeof outputImage !== "string" || !outputImage.length) throw new HttpError(502, "Model edit foto tidak mengembalikan gambar. Coba instruksi lain atau foto yang lebih kecil.");
    return json({ image_base64: outputImage, image_mime_type: "image/png", operation, billing: { paidModel: false, note: "Pemakaian dihitung dalam Neurons Workers AI; alokasi gratis harian berlaku dan penggunaan di atasnya dapat ditagih pada paket Paid." } });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Gagal memproses foto.";
    console.error("Photo API error", { status, message });
    return json({ error: message }, status);
  }
}

async function handleChatRequest(request: Request, env: Env): Promise<Response> {
  try {
    const { messages = [] } = (await request.json()) as { messages: ChatMessage[] };
    if (!Array.isArray(messages) || messages.length > 40) return json({ error: "Riwayat chat tidak valid atau terlalu panjang." }, 400);
    if (!messages.some((msg) => msg.role === "system")) messages.unshift({ role: "system", content: SYSTEM_PROMPT });
    const inputs = { messages, max_tokens: 1024, stream: true } satisfies AiTextGenerationInput & { stream: true };
    const stream = await env.AI.run<typeof CHAT_MODEL>(CHAT_MODEL, inputs);
    return new Response(stream, { headers: { ...corsHeaders, "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown AI error";
    console.error("Chat API error", message);
    return json({ error: "Gagal memproses chat AI.", detail: message.slice(0, 240) }, 500);
  }
}
