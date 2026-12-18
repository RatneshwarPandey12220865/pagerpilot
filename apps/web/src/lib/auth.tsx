"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, setToken, type Role } from "./api";

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  slackUserId: string | null;
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  login(email: string, password: string): Promise<void>;
  register(input: { name: string; email: string; password: string }): Promise<void>;
  logout(): void;
  refresh(): Promise<void>;
  can(role: Role): boolean;
}

const RANK: Record<Role, number> = { viewer: 0, responder: 1, admin: 2 };
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      setMe((await api<{ user: Me }>("/auth/me")).user);
    } catch {
      setToken(null);
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <Ctx.Provider
      value={{
        me,
        loading,
        async login(email, password) {
          setToken((await api<{ token: string }>("/auth/login", { method: "POST", json: { email, password } })).token);
          await refresh();
        },
        async register(input) {
          setToken((await api<{ token: string }>("/auth/register", { method: "POST", json: input })).token);
          await refresh();
        },
        logout() {
          setToken(null);
          setMe(null);
        },
        refresh,
        can: (role) => (me ? RANK[me.role] >= RANK[role] : false),
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}

export function useRequireAuth() {
  const auth = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!auth.loading && !auth.me) router.replace("/login");
  }, [auth.loading, auth.me, router]);
  return auth;
}
