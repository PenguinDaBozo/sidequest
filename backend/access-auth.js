const ACCESS_EMAIL_DOMAIN = "mit.edu";
import { createRemoteJWKSet, jwtVerify } from "jose";

const jwksCache = new Map();

function accessKeys(teamDomain) {
  let keySet = jwksCache.get(teamDomain.origin);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain));
    jwksCache.set(teamDomain.origin, keySet);
  }
  return keySet;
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

  const { payload: claims } = await jwtVerify(assertion, accessKeys(domainUrl), {
    algorithms: ["RS256"],
    audience,
    issuer: domainUrl.origin,
    clockTolerance: 60,
  });

  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const allowedDomain = String(settings.ACCESS_EMAIL_DOMAIN ?? ACCESS_EMAIL_DOMAIN).trim().toLowerCase();
  if (!email.endsWith(`@${allowedDomain}`)) throw new Error("Use a verified MIT email address to sign in.");
  return {
    email,
    name: typeof claims.name === "string" ? claims.name.trim().slice(0, 100) : "",
    subject: typeof claims.sub === "string" && claims.sub.trim() ? claims.sub.trim() : email,
  };
}

export function localAccessIdentity(settings = {}) {
  if (settings.NODE_ENV !== "development" || settings.ALLOW_LOCAL_DEMO_IDENTITY !== "true") return null;
  const email = String(settings.DEV_AUTH_EMAIL ?? "").trim().toLowerCase();
  if (!email.endsWith("@mit.edu")) return null;
  return { email, name: "Local SideQuest User", subject: `local:${email}` };
}
