export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/auth/start") {
      return Response.redirect(new URL("/app", request.url), 302);
    }

    // The public root is the landing page. Keep SPA pages behind the Worker
    // Access policy by moving query-based app routes onto a protected path.
    if (pathname === "/") {
      const page = url.searchParams.get("page");
      if (page && !["help", "faq"].includes(page)) {
        const appUrl = new URL(`/app${url.search}`, url);
        return Response.redirect(appUrl, 302);
      }
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      if (!env.SIDEQUEST_API) {
        return Response.json({ msg: "The SideQuest API Worker is not connected yet." }, { status: 503 });
      }
      return env.SIDEQUEST_API.fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
