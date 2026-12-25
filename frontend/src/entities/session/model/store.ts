import { create } from 'zustand';
import { apiRequest, getStoredToken, setStoredToken } from '@/shared/api/client';

export interface User {
  id: string;
  username: string;
}

export interface UserProfile {
  user_id: string;
  username?: string;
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
  username: string;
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
  login: (username: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  updateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  logout: () => void;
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
      const user = profile.username ? { id: profile.user_id, username: profile.username } : null;
      set({ token, user, profile, isHydrating: false });
    } catch {
      setStoredToken(null);
      set({ token: null, user: null, profile: null, isHydrating: false });
    }
  },

  login: async (username, password) => {
    set({ error: null });
    const data = await apiRequest<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setStoredToken(data.access_token);
    set({ token: data.access_token, user: data.user, profile: data.profile });
  },

  register: async (payload) => {
    set({ error: null });
    const data = await apiRequest<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setStoredToken(data.access_token);
    set({ token: data.access_token, user: data.user, profile: data.profile });
  },

  updateProfile: async (patch) => {
    const updated = await apiRequest<UserProfile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    set({ profile: updated });
  },

  logout: () => {
    setStoredToken(null);
    set({ token: null, user: null, profile: null, error: null });
  },
}));
