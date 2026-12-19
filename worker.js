import { onRequest } from "./functions/api/[[path]].js";
import { onRequestPost as authEmail } from "./functions/api/auth/email.js";
import { onRequestPost as authExchange } from "./functions/api/auth/exchange.js";

export default {
  fetch(request, env) {
    const url = new URL(request.url);

    // الموقع التقريبي من Cloudflare
    if (url.pathname === "/api" && url.searchParams.has("geo")) {
      const c = request.cf || {};
      return Response.json(
        { country: c.country, city: c.city, lat: c.latitude, lng: c.longitude, isp: c.asOrganization },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // مسارات تسجيل الدخول (كانت ناقصة، وهذا سبب عدم وصول الرمز)
    if (url.pathname === "/api/auth/email") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      return authEmail({ request, env });
    }
    if (url.pathname === "/api/auth/exchange") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      return authExchange({ request, env });
    }

    if (url.pathname.startsWith("/api/")) return onRequest({ request, env });
    return env.ASSETS.fetch(request);
  },
};
