import { create } from 'zustand';
import { apiRequest, getStoredToken } from '@/shared/api/client';
import { useDiaryStore } from '@/entities/diary/model/store';
import { useDailyReportStore } from '@/entities/diary/model/reportStore';
import { useSessionStore } from '@/entities/session/model/store';

export type CoachVoiceId = 'dmitry' | 'svetlana';

export interface CoachConversation {
  id: string;
  user_id: string;
  title: string;
  message_count: number;
  last_message?: string;
  last_input_mode?: string;
  created_at: string;
  updated_at: string;
}

export interface CoachMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  input_mode: 'text' | 'voice_note' | 'voice_live';
  output_mode: 'text' | 'voice_live';
  content: string;
  audio_url?: string;
  audio_mime?: string;
  duration_ms?: number;
  actions?: string[];
  created_at: string;
}

export interface LiveVoiceCallbacks {
  onTranscript?: (text: string) => void;
  onStatus?: (label: string) => void;
  onToken?: (delta: string) => void;
  onAudioChunk?: (audioBase64: string, audioMime: string, index: number) => void;
}

interface CoachStoreState {
  conversations: CoachConversation[];
  activeConversationId: string | null;
  messages: CoachMessage[];
  loadingList: boolean;
  loadingMessages: boolean;
  isStreaming: boolean;
  streamingReply: string;
  statusLabel: string | null;
  error: string | null;

  fetchConversations: () => Promise<CoachConversation[]>;
  selectConversation: (id: string) => Promise<void>;
  createConversation: () => Promise<CoachConversation>;
  renameConversation: (id: string, title: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  sendTextMessage: (text: string, timezone: string) => Promise<void>;
  sendVoiceNote: (blob: Blob, durationMs: number, timezone: string) => Promise<void>;
  sendVoiceLive: (
    blob: Blob,
    voice: CoachVoiceId,
    timezone: string,
    callbacks?: LiveVoiceCallbacks,
  ) => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

async function consumeSSEStream(
  res: Response,
  onEvent: (eventName: string, data: Record<string, unknown>) => void,
): Promise<void> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string; detail?: string };
      msg = errJson.detail || errJson.error || msg;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  if (!res.body) {
    throw new Error('Пустой поток ответа');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split('\n\n');
    buf = frames.pop() ?? '';

    for (const frame of frames) {
      let evName = 'message';
      let dataStr = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event: ')) {
          evName = line.slice(7).trim();
        } else if (line.startsWith('data: ')) {
          dataStr += line.slice(6);
        }
      }
      if (!dataStr) continue;
      try {
        const parsed = JSON.parse(dataStr) as Record<string, unknown>;
        onEvent(evName, parsed);
      } catch {
        // Ignore malformed frame
      }
    }
  }
}

function syncDiaryAndProfile(data: Record<string, unknown>) {
  const mutated = data.mutated_dates;
  if (Array.isArray(mutated) && mutated.length > 0) {
    const diary = useDiaryStore.getState();
    void Promise.all(
      mutated.filter((d): d is string => typeof d === 'string').map((d) => diary.fetchDay(d, { force: true })),
    );
  }
  if (data.profile_updated === true) {
    void useSessionStore.getState().refreshProfile();
  }
  if (data.report_created === true) {
    void useDailyReportStore.getState().loadStatusAndJournal();
  }
}

export const useCoachStore = create<CoachStoreState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messages: [],
  loadingList: false,
  loadingMessages: false,
  isStreaming: false,
  streamingReply: '',
  statusLabel: null,
  error: null,

  clearError: () => set({ error: null }),

  fetchConversations: async () => {
    set({ loadingList: true });
    try {
      const res = await apiRequest<{ conversations: CoachConversation[] }>(
        '/api/coach/conversations',
      );
      const list = res.conversations || [];
      set({ conversations: list, loadingList: false });
      return list;
    } catch {
      set({ loadingList: false });
      return [];
    }
  },

  selectConversation: async (id: string) => {
    set({ activeConversationId: id, loadingMessages: true, error: null, streamingReply: '' });
    try {
      const res = await apiRequest<{
        conversation: CoachConversation;
        messages: CoachMessage[];
      }>(`/api/coach/conversations/${encodeURIComponent(id)}`);
      set({
        activeConversationId: res.conversation.id,
        messages: res.messages || [],
        loadingMessages: false,
      });
    } catch (err) {
      set({
        loadingMessages: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить чат',
      });
    }
  },

  createConversation: async () => {
    const created = await apiRequest<CoachConversation>('/api/coach/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: 'Новый чат' }),
    });
    set((s) => ({
      conversations: [created, ...s.conversations.filter((c) => c.id !== created.id)],
      activeConversationId: created.id,
      messages: [],
      streamingReply: '',
      error: null,
    }));
    return created;
  },

  renameConversation: async (id: string, title: string) => {
    const updated = await apiRequest<CoachConversation>(
      `/api/coach/conversations/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      },
    );
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === id ? { ...c, title: updated.title } : c,
      ),
    }));
  },

  deleteConversation: async (id: string) => {
    await apiRequest(`/api/coach/conversations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const nextList = get().conversations.filter((c) => c.id !== id);
    const wasActive = get().activeConversationId === id;
    set({
      conversations: nextList,
      activeConversationId: wasActive ? (nextList[0]?.id ?? null) : get().activeConversationId,
      messages: wasActive ? [] : get().messages,
    });
    if (wasActive && nextList[0]) {
      void get().selectConversation(nextList[0].id);
    }
  },

  sendTextMessage: async (text: string, timezone: string) => {
    const clean = text.trim();
    if (!clean || get().isStreaming) return;

    let convId = get().activeConversationId;
    if (!convId) {
      const created = await get().createConversation();
      convId = created.id;
    }

    const tempUserId = `temp-u-${Date.now()}`;
    const optimisticUser: CoachMessage = {
      id: tempUserId,
      conversation_id: convId,
      role: 'user',
      input_mode: 'text',
      output_mode: 'text',
      content: clean,
      created_at: new Date().toISOString(),
    };

    set((s) => ({
      messages: [...s.messages, optimisticUser],
      isStreaming: true,
      streamingReply: '',
      statusLabel: 'Думаю…',
      error: null,
    }));

    try {
      const token = getStoredToken();
      const res = await fetch('/api/ai/coach/chat/text', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          conversation_id: convId,
          message: clean,
          timezone,
        }),
      });

      await consumeSSEStream(res, (ev, data) => {
        if (ev === 'user_message' && data.id) {
          const persisted = data as unknown as CoachMessage;
          set((s) => ({
            messages: s.messages.map((m) => (m.id === tempUserId ? persisted : m)),
          }));
        } else if (ev === 'status' && typeof data.label === 'string') {
          set({ statusLabel: data.label });
        } else if (ev === 'token' && typeof data.delta === 'string') {
          set((s) => ({
            statusLabel: null,
            streamingReply: s.streamingReply + (data.delta as string),
          }));
        } else if (ev === 'error') {
          throw new Error(String(data.error || 'Ошибка ответа Коуча'));
        } else if (ev === 'done') {
          const asstMsg = data.message as CoachMessage | undefined;
          const fallbackMsg: CoachMessage = {
            id: `a-${Date.now()}`,
            conversation_id: convId!,
            role: 'assistant',
            input_mode: 'text',
            output_mode: 'text',
            content: String(data.reply || get().streamingReply),
            actions: Array.isArray(data.actions) ? (data.actions as string[]) : [],
            created_at: new Date().toISOString(),
          };
          set((s) => ({
            messages: [...s.messages, asstMsg || fallbackMsg],
            streamingReply: '',
            statusLabel: null,
          }));
          syncDiaryAndProfile(data);
        }
      });

      // Refresh conversation list after short delay so auto-generated title appears
      window.setTimeout(() => {
        void get().fetchConversations();
      }, 1500);
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Не удалось отправить сообщение',
        streamingReply: '',
        statusLabel: null,
      });
    } finally {
      set({ isStreaming: false, statusLabel: null });
    }
  },

  sendVoiceNote: async (blob: Blob, durationMs: number, timezone: string) => {
    if (!blob || blob.size === 0 || get().isStreaming) return;

    let convId = get().activeConversationId;
    if (!convId) {
      const created = await get().createConversation();
      convId = created.id;
    }

    set({
      isStreaming: true,
      streamingReply: '',
      statusLabel: 'Обрабатываю голосовое…',
      error: null,
    });

    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      const form = new FormData();
      form.append('audio', blob, `voice_note.${ext}`);
      form.append('conversation_id', convId);
      form.append('timezone', timezone);
      form.append('duration_ms', String(Math.max(0, Math.round(durationMs))));

      const token = getStoredToken();
      const res = await fetch('/api/ai/coach/chat/voice-note', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });

      await consumeSSEStream(res, (ev, data) => {
        if (ev === 'user_message' && data.id) {
          const persisted = data as unknown as CoachMessage;
          set((s) => ({
            messages: [...s.messages, persisted],
            statusLabel: 'Коуч печатает…',
          }));
        } else if (ev === 'status' && typeof data.label === 'string') {
          set({ statusLabel: data.label });
        } else if (ev === 'token' && typeof data.delta === 'string') {
          set((s) => ({
            statusLabel: null,
            streamingReply: s.streamingReply + (data.delta as string),
          }));
        } else if (ev === 'error') {
          throw new Error(String(data.error || 'Ошибка обработки голосового'));
        } else if (ev === 'done') {
          const asstMsg = data.message as CoachMessage | undefined;
          const fallbackMsg: CoachMessage = {
            id: `a-${Date.now()}`,
            conversation_id: convId!,
            role: 'assistant',
            input_mode: 'voice_note',
            output_mode: 'text',
            content: String(data.reply || get().streamingReply),
            actions: Array.isArray(data.actions) ? (data.actions as string[]) : [],
            created_at: new Date().toISOString(),
          };
          set((s) => ({
            messages: [...s.messages, asstMsg || fallbackMsg],
            streamingReply: '',
            statusLabel: null,
          }));
          syncDiaryAndProfile(data);
        }
      });

      window.setTimeout(() => {
        void get().fetchConversations();
      }, 1500);
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Не удалось отправить голосовое сообщение',
        streamingReply: '',
        statusLabel: null,
      });
    } finally {
      set({ isStreaming: false, statusLabel: null });
    }
  },

  sendVoiceLive: async (blob, voice, timezone, callbacks) => {
    if (!blob || blob.size === 0 || get().isStreaming) return;

    let convId = get().activeConversationId;
    if (!convId) {
      const created = await get().createConversation();
      convId = created.id;
    }

    set({
      isStreaming: true,
      streamingReply: '',
      statusLabel: 'Распознаю речь…',
      error: null,
    });

    try {
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      const form = new FormData();
      form.append('audio', blob, `voice_live.${ext}`);
      form.append('conversation_id', convId);
      form.append('timezone', timezone);
      form.append('voice', voice);

      const token = getStoredToken();
      const res = await fetch('/api/ai/coach/chat/voice-live', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });

      await consumeSSEStream(res, (ev, data) => {
        if (ev === 'transcript' && typeof data.text === 'string') {
          callbacks?.onTranscript?.(data.text);
          set({ statusLabel: 'Коуч думает…' });
        } else if (ev === 'user_message' && data.id) {
          const persisted = data as unknown as CoachMessage;
          set((s) => ({ messages: [...s.messages, persisted] }));
        } else if (ev === 'status' && typeof data.label === 'string') {
          set({ statusLabel: data.label });
          callbacks?.onStatus?.(data.label);
        } else if (ev === 'token' && typeof data.delta === 'string') {
          const delta = data.delta as string;
          set((s) => ({
            statusLabel: null,
            streamingReply: s.streamingReply + delta,
          }));
          callbacks?.onToken?.(delta);
        } else if (ev === 'audio_chunk' && typeof data.audio_base64 === 'string') {
          callbacks?.onAudioChunk?.(
            data.audio_base64,
            String(data.audio_mime || 'audio/mpeg'),
            Number(data.index || 0),
          );
        } else if (ev === 'error') {
          throw new Error(String(data.error || 'Ошибка живого диалога'));
        } else if (ev === 'done') {
          const asstMsg = data.message as CoachMessage | undefined;
          if (asstMsg) {
            set((s) => ({
              messages: [...s.messages, asstMsg],
              streamingReply: '',
              statusLabel: null,
            }));
          } else {
            set({ streamingReply: '', statusLabel: null });
          }
          syncDiaryAndProfile(data);
        }
      });

      window.setTimeout(() => {
        void get().fetchConversations();
      }, 1500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось связаться с Коучем';
      set({ error: msg, streamingReply: '', statusLabel: null });
      throw err;
    } finally {
      set({ isStreaming: false, statusLabel: null });
    }
  },

  reset: () =>
    set({
      conversations: [],
      activeConversationId: null,
      messages: [],
      loadingList: false,
      loadingMessages: false,
      isStreaming: false,
      streamingReply: '',
      statusLabel: null,
      error: null,
    }),
}));
