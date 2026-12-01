const ACCESS_EMAIL_DOMAIN = "mit.edu";
const jwksCache = new Map();

function decodeSegment(segment) {
  const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), character => character.charCodeAt(0))));
}

async function accessKeys(teamDomain) {
  let cached = jwksCache.get(teamDomain);
  if (!cached || cached.expiresAt <= Date.now()) {
    const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Could not verify Cloudflare Access keys.");
    const body = await response.json();
    if (!Array.isArray(body.keys)) throw new Error("Cloudflare Access returned invalid signing keys.");
    const maxAge = Number(response.headers.get("cache-control")?.match(/max-age=(\d+)/i)?.[1] ?? 3600);
    cached = { keys: body.keys, expiresAt: Date.now() + Math.min(Math.max(maxAge, 60), 86400) * 1000 };
    jwksCache.set(teamDomain, cached);
  }
  return cached.keys;
}

/** Verify the signed assertion because Static Assets and service bindings do not pass ctx.access. */
export async function verifyAccessAssertion(assertion, settings = {}) {
  if (!assertion || typeof assertion !== "string") return null;

  const teamDomain = String(settings.ACCESS_TEAM_DOMAIN ?? "").trim().replace(/\/$/, "");
  const audience = String(settings.ACCESS_AUD ?? "").trim();
  if (!teamDomain || !audience) throw new Error("Cloudflare Access is not configured.");
  let domainUrl;
  try { domainUrl = new URL(teamDomain); }
  catch { throw new Error("Cloudflare Access is not configured."); }
  if (domainUrl.protocol !== "https:" || domainUrl.pathname !== "/" || domainUrl.search || domainUrl.hash) {
    throw new Error("Cloudflare Access team domain must be an HTTPS origin.");
  }

  const parts = assertion.split(".");
  if (parts.length !== 3) throw new Error("Invalid Cloudflare Access assertion.");
  const header = decodeSegment(parts[0]);
  const claims = decodeSegment(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Unsupported Cloudflare Access assertion.");
  const jwk = (await accessKeys(domainUrl.origin)).find(key => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("Cloudflare Access signing key was not found.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const payload = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = Uint8Array.from(atob(parts[2].replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - parts[2].length % 4) % 4)), character => character.charCodeAt(0));
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, payload)) throw new Error("Invalid Cloudflare Access signature.");

  const now = Math.floor(Date.now() / 1000);
  const tokenAudience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== domainUrl.origin || !tokenAudience.includes(audience)
    || !Number.isFinite(claims.exp) || claims.exp <= now
    || (Number.isFinite(claims.nbf) && claims.nbf > now + 60)) {
    throw new Error("Cloudflare Access assertion is expired or intended for another app.");
  }

  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const allowedDomain = String(settings.ACCESS_EMAIL_DOMAIN ?? ACCESS_EMAIL_DOMAIN).trim().toLowerCase();
  if (!email.endsWith(`@${allowedDomain}`)) throw new Error("Use a verified MIT email address to sign in.");
  return { email, name: typeof claims.name === "string" ? claims.name.trim().slice(0, 100) : "", subject: String(claims.sub ?? email) };
}

export function localAccessIdentity(settings = {}) {
  if (settings.NODE_ENV !== "development" || settings.ALLOW_LOCAL_DEMO_IDENTITY !== "true") return null;
  const email = String(settings.DEV_AUTH_EMAIL ?? "").trim().toLowerCase();
  if (!email.endsWith("@mit.edu")) return null;
  return { email, name: "Local SideQuest User", subject: `local:${email}` };
}
