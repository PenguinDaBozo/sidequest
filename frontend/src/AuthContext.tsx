import { apiFetch } from "./api";
import { createContext, useContext, useEffect, useState } from "react";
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

    async function checkLogin() {
      try {
        // Do not follow an Access challenge from a background session check.
        // Only the explicit /auth/start navigation may begin MIT sign-in.
        const response = await apiFetch("/api/auth-status", { signal: controller.signal, redirect: "manual" });
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted) {
          const validStatus = typeof data?.isLoggedIn === "boolean";
          setAuthIssue(validStatus && response.ok ? "" : typeof data?.msg === "string" ? data.msg : "SideQuest couldn't verify your MIT sign-in. Try again.");
          setIsLoggedIn(validStatus && data.isLoggedIn);
          setUserName(data?.name ?? "");
          setUserKerb(data?.kerb ?? "");
        }
      } catch {
        if (!controller.signal.aborted) {
          setIsLoggedIn(false);
          setAuthIssue("SideQuest couldn't reach the sign-in service. Check your connection and try again.");
        }
      } finally {
        if (!controller.signal.aborted) setCheckingSession(false);
      }
    }

    void checkLogin();
    return () => controller.abort();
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
