# Fati-X Foto Hybrid AI Worker

Cloudflare Worker backend for the Fati-X Foto Android AI Lab. It provides:

- `POST /api/chat` — template chat endpoint.
- `GET /api/health` — non-sensitive service status.
- `POST /api/photo` — authenticated photo analysis and editing.

## Deploy

The Worker requires the existing Workers AI binding named `AI` and static assets binding `ASSETS`.

Set an app token as a Cloudflare Worker secret (do not commit it):

```bash
npx wrangler secret put API_TOKEN
```

Paste a long random value when prompted. Enter the same value in Android **AI Lab → API SETTINGS → API Key / Bearer token**. For a production app distributed to other people, replace this shared test token with per-user authentication; any shared secret stored on a client can potentially be extracted.

## Photo API

Android sends JSON to `/api/photo`:

```json
{
  "operation": "object_remove",
  "prompt": "Hapus kursi merah di sebelah kiri",
  "image": "BASE64_JPEG",
  "image_mime_type": "image/jpeg"
}
```

Supported operations:

| Operation | Model / behavior | Cost control |
|---|---|---|
| `analyze` | Qwen vision model returns text | Workers AI Neurons allocation |
| `object_remove` | FLUX.2 Klein reference-image edit | Workers AI Neurons allocation |
| `generative_fill` | FLUX.2 Klein reference-image edit | Workers AI Neurons allocation |
| `portrait` | Conservative FLUX.2 Klein edit | Workers AI Neurons allocation |
| `upscale` | Prompt-guided FLUX.2 Klein enhancement; not a dedicated super-resolution model | Workers AI Neurons allocation |
| `background_replace` | FLUX.2 Klein reference-image edit | Workers AI Neurons allocation |
| `restore` | Prompt-guided FLUX.2 Klein restoration | Workers AI Neurons allocation |
| `generate` | FLUX.2 Klein text-to-image/reference edit | Workers AI Neurons allocation |
| `background_remove` | Bria RMBG 3.0 transparent PNG cutout | About US$0.018/image; disabled by default and requires KV + explicit enable flag |

Successful image operations return JSON with `image_base64` and `image_mime_type`. `analyze` returns `text`.

## Paid background-removal guard

Bria RMBG 3.0 is disabled unless all three are configured:

1. Create a KV namespace and bind it to this Worker as `AI_BUDGET`.
2. Add a Worker variable `ENABLE_PAID_BACKGROUND_REMOVAL` with value `true`.
3. Add a Worker variable `PAID_IMAGE_DAILY_LIMIT` with the maximum number of requests per UTC day (1–100).

If any setting is missing, the endpoint refuses paid background-removal requests. KV counter is a conservative low-volume guard, not an atomic billing ledger; do not use it as a hard financial guarantee for a public/high-traffic service. For public distribution, add authenticated per-user quotas and a transactional budget service before enabling paid operations.

## Important limits

- The Android client prepares reference images with a maximum side of 500 px for FLUX.2 Klein, because the model's reference-image inputs must be smaller than 512×512. This is a preview-quality workflow, not full-resolution processing.
- FLUX edits are generative and may alter details beyond the requested area. They are not pixel-precise masked inpainting.
- Online operations transmit the selected photo to Cloudflare and its model provider. Review provider retention and terms before use.
- Workers AI includes 10,000 Neurons/day at no charge. Usage above that requires Workers Paid and is billed according to model pricing. Some partner models have separate per-image prices.
- The existing offline ML Kit cutout remains available and does not call this Worker.
