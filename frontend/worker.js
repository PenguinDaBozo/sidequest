export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/auth/start") {
      return Response.redirect(new URL("/api/auth-redirect", request.url), 302);
    }

    // The public root is the landing page. Move private query-based SPA pages
    // under /app so the app can send signed-out visitors back here; APIs remain
    // independently protected by Cloudflare Access and backend auth.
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
