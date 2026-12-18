const MAX_BODY_BYTES = 12 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function readLimitedBody(request, maxBytes) {
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new RangeError("Request body too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

const worker = {
  async fetch(request, env) {
    const allowedOrigin = env.ALLOWED_ORIGIN;
    const origin = request.headers.get("Origin");
    const originAllowed = Boolean(allowedOrigin && origin === allowedOrigin);
    const corsHeaders = {
      ...(originAllowed ? { "Access-Control-Allow-Origin": allowedOrigin } : {}),
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };

    const jsonResponse = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
      });

    if (
      !allowedOrigin ||
      !env.BREVO_API_KEY ||
      !env.FROM_EMAIL ||
      !env.TO_EMAIL ||
      !env.CONTACT_RATE_LIMIT
    ) {
      return jsonResponse(
        { success: false, error: "Worker configuration is incomplete." },
        500,
      );
    }

    if (!originAllowed) {
      return jsonResponse({ success: false, error: "Origin not allowed." }, 403);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== "POST") {
      return jsonResponse({ success: false, error: "Method not allowed." }, 405);
    }

    const contentType = request.headers.get("Content-Type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return jsonResponse({ success: false, error: "Expected a JSON request." }, 415);
    }

    const contentLength = Number(request.headers.get("Content-Length") ?? 0);
    if (contentLength > MAX_BODY_BYTES) {
      return jsonResponse({ success: false, error: "Request is too large." }, 413);
    }

    const clientIp = request.headers.get("CF-Connecting-IP");
    if (!clientIp) {
      return jsonResponse({ success: false, error: "Unable to verify request." }, 400);
    }

    try {
      const { success: withinLimit } = await env.CONTACT_RATE_LIMIT.limit({ key: clientIp });
      if (!withinLimit) {
        return jsonResponse(
          { success: false, error: "Too many requests. Please try again later." },
          429,
        );
      }

      let rawBody;
      try {
        rawBody = await readLimitedBody(request, MAX_BODY_BYTES);
      } catch (error) {
        if (error instanceof RangeError) {
          return jsonResponse({ success: false, error: "Request is too large." }, 413);
        }
        throw error;
      }

      let data;
      try {
        data = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ success: false, error: "Invalid JSON request." }, 400);
      }

      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return jsonResponse({ success: false, error: "Please provide valid contact details." }, 400);
      }

      const name = typeof data.name === "string" ? data.name.trim() : "";
      const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
      const subject = typeof data.subject === "string" ? data.subject.trim() : "";
      const message = typeof data.message === "string" ? data.message.trim() : "";

      if (
        !name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name) ||
        !email || email.length > 254 || !EMAIL_RE.test(email) ||
        /[\r\n]/.test(email) ||
        !subject || subject.length > 200 || /[\u0000-\u001f\u007f]/.test(subject) ||
        !message || message.length > 5000
      ) {
        return jsonResponse(
          { success: false, error: "Please provide valid contact details." },
          400,
        );
      }

      const escapeHTML = (value) =>
        value.replace(/[&<>"']/g, (char) => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char]);

      const safeName = escapeHTML(name);
      const safeEmail = escapeHTML(email);
      const safeSubject = escapeHTML(subject);
      const safeMessage = escapeHTML(message).replace(/\r?\n/g, "<br>");
      const sender = {
        name: env.FROM_NAME || "Mandeep Acharya",
        email: env.FROM_EMAIL,
      };

      const sendBrevoEmail = (payload) =>
        fetch("https://api.brevo.com/v3/smtp/email", {
          method: "POST",
          signal: AbortSignal.timeout(10000),
          headers: {
            accept: "application/json",
            "api-key": env.BREVO_API_KEY,
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
        });

      const [confirmationResult, notificationResult] = await Promise.allSettled([
        sendBrevoEmail({
          sender,
          to: [{ email }],
          subject: "Thank you for contacting me!",
          textContent:
            `Hello ${name},\n\nThank you for reaching out. I have received your message and will get back to you as soon as I can.\n\nBest,\nMandeep Acharya`,
          htmlContent: `
            <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:600px;margin:0 auto">
              <h2>Thank you for getting in touch</h2>
              <p>Hello ${safeName},</p>
              <p>Thank you for reaching out. I’ve received your message and will get back to you as soon as I can.</p>
              <p>Best,<br>Mandeep Acharya</p>
            </div>
          `,
        }),
        sendBrevoEmail({
          sender,
          to: [{ email: env.TO_EMAIL }],
          replyTo: { email, name },
          subject: `Portfolio contact: ${subject}`,
          textContent: `Name: ${name}\nEmail: ${email}\nSubject: ${subject}\n\nMessage:\n${message}`,
          htmlContent: `
            <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:700px;margin:0 auto">
              <h2>New portfolio contact</h2>
              <p><strong>Name:</strong> ${safeName}</p>
              <p><strong>Email:</strong> ${safeEmail}</p>
              <p><strong>Subject:</strong> ${safeSubject}</p>
              <p><strong>Message:</strong></p>
              <p>${safeMessage}</p>
            </div>
          `,
        }),
      ]);

      const failedStatuses = [confirmationResult, notificationResult]
        .filter((result) => result.status === "fulfilled" && !result.value.ok)
        .map((result) => result.value.status);
      const networkFailures = [confirmationResult, notificationResult]
        .filter((result) => result.status === "rejected");

      if (failedStatuses.length || networkFailures.length) {
        console.error("Brevo rejected one or more contact emails.", {
          statuses: failedStatuses,
          networkFailureCount: networkFailures.length,
        });
        return jsonResponse(
          { success: false, error: "Email could not be sent. Please try again." },
          502,
        );
      }

      return jsonResponse({
        success: true,
        message: "Your message has been sent successfully!",
      });
    } catch (error) {
      console.error("Contact form processing failed.", error instanceof Error ? error.message : "Unknown error");
      return jsonResponse(
        { success: false, error: "Something went wrong. Please try again." },
        500,
      );
    }
  },
};

export default worker;
