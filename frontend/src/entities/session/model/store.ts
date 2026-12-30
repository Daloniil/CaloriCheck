import { create } from 'zustand';
import {
  apiRequest,
  getStoredRefreshToken,
  getStoredToken,
  setStoredRefreshToken,
  setStoredToken,
} from '@/shared/api/client';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useSubscriptionStore } from '@/entities/subscription/model/store';
import { useCoachStore } from '@/entities/coach/model/store';

export interface User {
  id: string;
  username: string;
  email?: string;
  name?: string;
}

export interface UserProfile {
  user_id: string;
  username?: string;
  email?: string;
  name?: string;
  age: number;
  height_cm: number;
  weight_kg: number;
  sex: 'male' | 'female';
  activity_level: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
  goal_deficit_kcal: number;
  timezone: string;
  bmr: number;
  tdee: number;
  daily_target_kcal: number;
}

export interface RegisterPayload {
  email: string;
  name: string;
  password: string;
  age: number;
  height_cm: number;
  weight_kg: number;
  sex: 'male' | 'female';
  goal_deficit_kcal: number;
  timezone: string;
}

interface AuthResponse {
  access_token: string;
  refresh_token?: string;
  user: User;
  profile: UserProfile;
}

interface SessionState {
  token: string | null;
  user: User | null;
  profile: UserProfile | null;
  isHydrating: boolean;
  error: string | null;
  hydrate: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  updateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  logout: () => void;
  logoutAll: () => Promise<void>;
}

export const useSessionStore = create<SessionState>((set) => ({
  token: getStoredToken(),
  user: null,
  profile: null,
  isHydrating: Boolean(getStoredToken()),
  error: null,

  hydrate: async () => {
    const token = getStoredToken();
    if (!token) {
      set({ isHydrating: false, token: null, profile: null });
      return;
    }
    set({ isHydrating: true, error: null });
    try {
      const profile = await apiRequest<UserProfile>('/api/profile');
      const user = profile.username
        ? {
            id: profile.user_id,
            username: profile.username,
            email: profile.email,
            name: profile.name,
          }
        : null;
      set({ token, user, profile, isHydrating: false });
    } catch {
      setStoredToken(null);
      set({ token: null, user: null, profile: null, isHydrating: false });
    }
  },

  refreshProfile: async () => {
    try {
      const profile = await apiRequest<UserProfile>('/api/profile');
      const user = profile.username
        ? {
            id: profile.user_id,
            username: profile.username,
            email: profile.email,
            name: profile.name,
          }
        : null;
      set({ user, profile });
    } catch {
      // Keep current profile on transient error
    }
  },

  login: async (identifier, password) => {
    set({ error: null });
    const data = await apiRequest<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: identifier, username: identifier, password }),
    });
    setStoredToken(data.access_token);
    if (data.refresh_token) setStoredRefreshToken(data.refresh_token);
    set({ token: data.access_token, user: data.user, profile: data.profile });
  },

  register: async (payload) => {
    set({ error: null });
    const data = await apiRequest<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setStoredToken(data.access_token);
    if (data.refresh_token) setStoredRefreshToken(data.refresh_token);
    set({ token: data.access_token, user: data.user, profile: data.profile });
  },

  updateProfile: async (patch) => {
    const updated = await apiRequest<UserProfile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    const user = updated.username
      ? {
          id: updated.user_id,
          username: updated.username,
          email: updated.email,
          name: updated.name,
        }
      : null;
    set((state) => ({
      profile: updated,
      user: user ?? state.user,
    }));
  },

  logout: () => {
    const refresh = getStoredRefreshToken();
    if (refresh) {
      void fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refresh }),
      }).catch(() => {});
    }
    setStoredToken(null);
    setStoredRefreshToken(null);
    useDiaryStore.getState().reset();
    useSubscriptionStore.getState().reset();
    useCoachStore.getState().reset();
    set({ token: null, user: null, profile: null, error: null });
  },

  logoutAll: async () => {
    try {
      await apiRequest('/api/auth/logout-all', { method: 'POST' });
    } catch {
      // Best-effort revocation
    }
    setStoredToken(null);
    setStoredRefreshToken(null);
    useDiaryStore.getState().reset();
    useSubscriptionStore.getState().reset();
    useCoachStore.getState().reset();
    set({ token: null, user: null, profile: null, error: null });
  },
}));
