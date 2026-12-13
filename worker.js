import { onRequest } from "./functions/api/[[path]].js";

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname.startsWith("/api/")) return onRequest({ request, env });
    return env.ASSETS.fetch(request);
  },
};
