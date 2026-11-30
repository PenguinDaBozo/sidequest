import { onRequest as proxyApi } from "./functions/api/[[path]].js";

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return proxyApi({ request, env });
    }
    return env.ASSETS.fetch(request);
  },
};
