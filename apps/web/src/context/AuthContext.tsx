import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ShopDTO } from '@printq/shared';
import { apiFetch, getStoredToken, setStoredToken } from '../lib/api';

export interface OwnerUser {
  id: string;
  name: string;
  email: string;
  phone: string;
}

interface AuthContextValue {
  user: OwnerUser | null;
  shop: ShopDTO | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: {
    shopName: string;
    ownerName: string;
    email: string;
    phone: string;
    password: string;
    address?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  setShop: (shop: ShopDTO) => void;
  setUser: (user: OwnerUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<OwnerUser | null>(null);
  const [shop, setShop] = useState<ShopDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshProfile = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ user: OwnerUser; shop: ShopDTO }>('/api/auth/me');
      setUser(data.user);
      setShop(data.shop);
    } catch {
      setStoredToken(null);
      setUser(null);
      setShop(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email: string, password: string) => {
    const data = await apiFetch<{ token: string; user: OwnerUser; shop: ShopDTO }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }
    );
    setStoredToken(data.token);
    setUser(data.user);
    setShop(data.shop);
  };

  const register = async (payload: {
    shopName: string;
    ownerName: string;
    email: string;
    phone: string;
    password: string;
    address?: string;
  }) => {
    const data = await apiFetch<{ token: string; user: OwnerUser; shop: ShopDTO }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    setStoredToken(data.token);
    setUser(data.user);
    setShop(data.shop);
  };

  const logout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setStoredToken(null);
    setUser(null);
    setShop(null);
  };

  return (
    <AuthContext.Provider
      value={{ user, shop, loading, login, register, logout, refreshProfile, setShop, setUser }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
