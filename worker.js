import { onRequest } from "./functions/api/[[path]].js";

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

    if (url.pathname.startsWith("/api/")) return onRequest({ request, env });
    return env.ASSETS.fetch(request);
  },
};
