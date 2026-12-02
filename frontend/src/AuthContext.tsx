import { apiFetch } from "./api";
import { AUTH_LOGOUT_SIGNAL } from "./authSession";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

type AuthContextType = {
  isLoggedIn: boolean;
  checkingSession: boolean;
  authIssue: string;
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
  const [authIssue, setAuthIssue] = useState("");
  const [userName, setUserName] = useState("");
  const [userKerb, setUserKerb] = useState("");
  const authGeneration = useRef(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isPublicRoot = window.location.pathname === "/"
      && (!params.has("page") || params.get("page") === "help" || params.get("page") === "faq");
    if (isPublicRoot) {
      setIsLoggedIn(false);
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
          setAuthIssue(validStatus && response.ok ? "" : typeof data?.msg === "string" ? data.msg : "SideQuest couldn't verify your MIT sign-in. Try again.");
          setIsLoggedIn(validStatus && data.isLoggedIn);
          setUserName(data?.name ?? "");
          setUserKerb(data?.kerb ?? "");
        }
      } catch {
        if (!controller.signal.aborted && generationAtStart === authGeneration.current) {
          setIsLoggedIn(false);
          setAuthIssue("SideQuest couldn't reach the sign-in service. Check your connection and try again.");
        }
      } finally {
        if (!controller.signal.aborted && generationAtStart === authGeneration.current) setCheckingSession(false);
      }
    }

    void checkLogin();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const clearSignedInState = (event: StorageEvent) => {
      if (event.key !== AUTH_LOGOUT_SIGNAL || !event.newValue) return;
      authGeneration.current += 1;
      setIsLoggedIn(false);
      setCheckingSession(false);
      setAuthIssue("");
      setUserName("");
      setUserKerb("");
    };
    window.addEventListener("storage", clearSignedInState);
    return () => window.removeEventListener("storage", clearSignedInState);
  }, []);

  return (
    <AuthContext.Provider value={{ isLoggedIn, checkingSession, authIssue, setIsLoggedIn, userName, setUserName, userKerb, setUserKerb }}>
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
