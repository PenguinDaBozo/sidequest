import api, { runBackgroundJobs } from "./api.js";

export default {
  fetch(request, env, context) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/health/")) {
      return api.fetch(request, env, context);
    }
    return new Response("SideQuest API", { status: 404 });
  },
  scheduled(_event, runtimeEnv, context) {
    context.waitUntil(runBackgroundJobs(runtimeEnv));
  },
};
