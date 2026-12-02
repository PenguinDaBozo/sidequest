export const AUTH_LOGOUT_SIGNAL = "sidequest-auth-logout";

/** Notify other tabs so they stop authenticated polling and clear in-memory identity. */
export function broadcastAuthLogout() {
  try {
    localStorage.setItem(AUTH_LOGOUT_SIGNAL, `${Date.now()}-${Math.random()}`);
  } catch {
    // Access logout still clears the shared Cloudflare session if storage is unavailable.
  }
}
