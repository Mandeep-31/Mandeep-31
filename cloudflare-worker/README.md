# Portfolio contact Worker

This Worker receives the existing JSON payload from the static portfolio and sends two transactional messages through Brevo. The browser request remains `{ name, email, subject, message }`; response JSON remains `{ success, message }` on success or `{ success: false, error }` on failure. The deployed Worker URL is not changed by this source file.

## Cloudflare configuration

Configure these on the existing `portfolio-contact` Worker before deploying the updated handler:

| Name | Cloudflare setting | Value |
| --- | --- | --- |
| `BREVO_API_KEY` | Secret | Brevo transactional email API key. Never put this in source, the frontend, GitHub Pages variables, or a `NEXT_PUBLIC_*` variable. |
| `TO_EMAIL` | Secret | Your private Gmail notification recipient. It is only read in the Worker and is never included in a response. |
| `FROM_EMAIL` | Variable | `hello@mandeepacharya.com.np`. Verify this sender/domain in Brevo first. |
| `ALLOWED_ORIGIN` | Variable | `https://mandeepacharya.com.np` (must exactly match the portfolio's Origin header). |
| `FROM_NAME` | Optional variable | Display name, e.g. `Mandeep Acharya`. |

Add a Cloudflare Rate Limiting binding named `CONTACT_RATE_LIMIT`, configured for **5 requests per client IP per 60 seconds**. This is a Worker binding, not a regular environment variable. The handler fails closed if the binding is missing. Cloudflare dashboard labels may vary; configure a rate-limiting binding with that binding name and the stated limit/window.

## Deploy without changing the URL

1. In Cloudflare Dashboard, open **Workers & Pages → `portfolio-contact` → Settings → Variables and Secrets**. Add/update the values above. Mark `BREVO_API_KEY` and `TO_EMAIL` as secrets.
2. Under **Settings → Bindings**, add/configure the rate-limiting binding `CONTACT_RATE_LIMIT` at 5 requests per minute per key.
3. Open the Worker code editor for that same Worker and replace the handler with `src/index.js` from this folder. Do not create a new Worker or change its route/name; that preserves the existing `workers.dev` URL.
4. Save and deploy the Worker.
5. Test using the portfolio form with an address you control. Confirm the visitor receives the confirmation; confirm the private notification arrives in Gmail and replying to it addresses the visitor. Do not test by placing real secrets into this repository.

The handler sends both Brevo requests and returns `success: true` only if both API calls return successful HTTP statuses. If one fails, the response is an error even if the other email may already have been accepted; retrying could therefore produce a duplicate for the message that succeeded.
