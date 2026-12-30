import { create } from 'zustand';
import { apiRequest } from '@/shared/api/client';

export interface SubscriptionStatus {
  is_pro: boolean;
  source: 'admin' | 'subscription' | 'gift' | 'none';
  provider: 'mock' | 'stripe' | 'gift' | 'admin' | 'none';
  status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'expired' | 'lifetime' | 'free';
  ends_at?: string | null;
  trial_end?: string | null;
  is_lifetime: boolean;
  cancel_at_period_end: boolean;
  can_start_trial: boolean;
  has_used_trial: boolean;
  has_used_gift_code: boolean;
  has_active_stripe: boolean;
  admin_grant_reason?: string;
}

interface RedeemResponse {
  redeemed: boolean;
  duration_days: number;
  subscription: SubscriptionStatus;
}

interface SubscriptionState {
  subscription: SubscriptionStatus | null;
  loading: boolean;
  paywallOpen: boolean;
  showPostRecordUpsell: boolean;
  fetchSubscription: () => Promise<SubscriptionStatus | null>;
  startSubscription: () => Promise<SubscriptionStatus>;
  cancelSubscription: () => Promise<SubscriptionStatus>;
  resumeSubscription: () => Promise<SubscriptionStatus>;
  redeemGiftCode: (code: string) => Promise<RedeemResponse>;
  openPaywall: () => void;
  closePaywall: () => void;
  triggerPostRecordUpsell: () => void;
  dismissPostRecordUpsell: () => void;
  reset: () => void;
}

const UPSELL_DISMISSED_KEY = 'caloricheck_upsell_dismissed_at';

export const useSubscriptionStore = create<SubscriptionState>((set, get) => ({
  subscription: null,
  loading: false,
  paywallOpen: false,
  showPostRecordUpsell: false,

  fetchSubscription: async () => {
    set({ loading: true });
    try {
      const data = await apiRequest<SubscriptionStatus>('/api/me/subscription');
      set({
        subscription: data,
        loading: false,
        showPostRecordUpsell: data.is_pro ? false : get().showPostRecordUpsell,
      });
      return data;
    } catch {
      set({ loading: false });
      return null;
    }
  },

  startSubscription: async () => {
    const data = await apiRequest<SubscriptionStatus>('/api/billing/subscribe', {
      method: 'POST',
    });
    set({ subscription: data, showPostRecordUpsell: false });
    return data;
  },

  cancelSubscription: async () => {
    const data = await apiRequest<SubscriptionStatus>('/api/billing/cancel', {
      method: 'POST',
    });
    set({ subscription: data });
    return data;
  },

  resumeSubscription: async () => {
    const data = await apiRequest<SubscriptionStatus>('/api/billing/resume', {
      method: 'POST',
    });
    set({ subscription: data });
    return data;
  },

  redeemGiftCode: async (code: string) => {
    const res = await apiRequest<RedeemResponse>('/api/gift-codes/redeem', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    set({ subscription: res.subscription, showPostRecordUpsell: false });
    return res;
  },

  openPaywall: () => set({ paywallOpen: true }),
  closePaywall: () => set({ paywallOpen: false }),

  triggerPostRecordUpsell: () => {
    const sub = get().subscription;
    if (sub?.is_pro) return;
    try {
      const dismissedAt = Number(sessionStorage.getItem(UPSELL_DISMISSED_KEY) || 0);
      if (dismissedAt && Date.now() - dismissedAt < 10 * 60 * 1000) return;
    } catch {
      // Ignore storage errors
    }
    set({ showPostRecordUpsell: true });
  },

  dismissPostRecordUpsell: () => {
    try {
      sessionStorage.setItem(UPSELL_DISMISSED_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors
    }
    set({ showPostRecordUpsell: false });
  },

  reset: () =>
    set({
      subscription: null,
      loading: false,
      paywallOpen: false,
      showPostRecordUpsell: false,
    }),
}));
