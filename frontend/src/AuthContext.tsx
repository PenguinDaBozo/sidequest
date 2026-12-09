import { apiFetch } from "./api";
import { AUTH_LOGOUT_SIGNAL } from "./authSession";
import { CURRENT_TERMS_VERSION } from "./data/legal";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

type AuthContextType = {
  isLoggedIn: boolean;
  checkingSession: boolean;
  accountSuspended: boolean;
  authIssue: string;
  termsAcceptanceRequired: boolean;
  setTermsAcceptanceRequired: (value: boolean) => void;
  setIsLoggedIn: (value: boolean) => void;
  userName: string;
  setUserName: (value: string) => void;
  userKerb: string;
  setUserKerb: (value: string) => void;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isLoggedIn, setIsLoggedIn] = useState(false);

  const [checkingSession, setCheckingSession] = useState(true);
  const [accountSuspended, setAccountSuspended] = useState(false);
  const [authIssue, setAuthIssue] = useState("");
  const [termsAcceptanceRequired, setTermsAcceptanceRequired] = useState(false);
  const [userName, setUserName] = useState("");
  const [userKerb, setUserKerb] = useState("");
  const authGeneration = useRef(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isPublicRoot = window.location.pathname === "/"
      && (!params.has("page") || params.get("page") === "help" || params.get("page") === "faq");
    if (isPublicRoot) {
      setIsLoggedIn(false);
      setAccountSuspended(false);
      setTermsAcceptanceRequired(false);
      setCheckingSession(false);
      return;
    }

    const controller = new AbortController();
    const generationAtStart = authGeneration.current;

    async function checkLogin() {
      try {
        // Do not follow an Access challenge from a background session check.
        // Only the explicit /auth/start navigation may begin MIT sign-in.
        const response = await apiFetch("/api/auth-status", { signal: controller.signal, redirect: "manual" });
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted && generationAtStart === authGeneration.current) {
          const validStatus = typeof data?.isLoggedIn === "boolean";
          const authenticated = validStatus && response.ok && data.isLoggedIn;
          const acceptanceRequired = authenticated && data.termsAcceptedVersion !== CURRENT_TERMS_VERSION;
          const suspended = authenticated && data.accountSuspended === true;
          setAuthIssue(validStatus && response.ok ? "" : typeof data?.msg === "string" ? data.msg : "Busy Beaver couldn't verify your MIT sign-in. Try again.");
          setAccountSuspended(suspended);
          setTermsAcceptanceRequired(acceptanceRequired);
          setIsLoggedIn(authenticated && !acceptanceRequired && !suspended);
          setUserName(data?.name ?? "");
          setUserKerb(data?.kerb ?? "");
        }
      } catch {
        if (!controller.signal.aborted && generationAtStart === authGeneration.current) {
          setIsLoggedIn(false);
          setAccountSuspended(false);
          setTermsAcceptanceRequired(false);
          setAuthIssue("Busy Beaver couldn't reach the sign-in service. Check your connection and try again.");
        }
      } finally {
        if (!controller.signal.aborted && generationAtStart === authGeneration.current) setCheckingSession(false);
      }
    }

    void checkLogin();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!isLoggedIn && !accountSuspended) return;
    const controller = new AbortController();
    let checking = false;
    const refreshAccountStatus = async () => {
      if (checking || document.visibilityState === "hidden") return;
      checking = true;
      try {
        const response = await apiFetch("/api/auth-status", { signal: controller.signal, cache: "no-store", redirect: "manual" });
        const data = await response.json().catch(() => null);
        if (controller.signal.aborted || !response.ok || typeof data?.isLoggedIn !== "boolean") return;
        const authenticated = data.isLoggedIn === true;
        const suspended = authenticated && data.accountSuspended === true;
        const acceptanceRequired = authenticated && data.termsAcceptedVersion !== CURRENT_TERMS_VERSION;
        setAccountSuspended(suspended);
        setTermsAcceptanceRequired(acceptanceRequired);
        setIsLoggedIn(authenticated && !suspended && !acceptanceRequired);
        setUserName(data?.name ?? "");
        setUserKerb(data?.kerb ?? "");
      } catch {
        // Keep the current access state when a background status check fails.
      } finally {
        checking = false;
      }
    };
    const onVisibilityChange = () => { if (document.visibilityState === "visible") void refreshAccountStatus(); };
    const interval = window.setInterval(() => void refreshAccountStatus(), 60_000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onVisibilityChange);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onVisibilityChange);
    };
  }, [isLoggedIn, accountSuspended]);

  useEffect(() => {
    const clearSignedInState = (event: StorageEvent) => {
      if (event.key !== AUTH_LOGOUT_SIGNAL || !event.newValue) return;
      authGeneration.current += 1;
      setIsLoggedIn(false);
      setAccountSuspended(false);
      setTermsAcceptanceRequired(false);
      setCheckingSession(false);
      setAuthIssue("");
      setUserName("");
      setUserKerb("");
    };
    window.addEventListener("storage", clearSignedInState);
    return () => window.removeEventListener("storage", clearSignedInState);
  }, []);

  return (
    <AuthContext.Provider value={{ isLoggedIn, checkingSession, accountSuspended, authIssue, termsAcceptanceRequired, setTermsAcceptanceRequired, setIsLoggedIn, userName, setUserName, userKerb, setUserKerb }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be inside AuthProvider");
  }

  return context;
}
