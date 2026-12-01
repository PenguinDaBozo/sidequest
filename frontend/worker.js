export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      if (!env.SIDEQUEST_API) {
        return Response.json({ msg: "The SideQuest API Worker is not connected yet." }, { status: 503 });
      }
      return env.SIDEQUEST_API.fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
