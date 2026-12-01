export async function onRequest({ request, env }) {
  if (!env.SIDEQUEST_API) {
    return Response.json({ msg: "The SideQuest API Worker is not connected yet." }, { status: 503 });
  }
  return env.SIDEQUEST_API.fetch(request);
}
