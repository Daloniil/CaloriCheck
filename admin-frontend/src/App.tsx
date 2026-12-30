import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiFetch,
  getToken,
  setToken,
  type AdminSection,
  type AdminSummary,
  type AdminUserItem,
  type LLMTrace,
  type PaginatedTracesResponse,
  type PaginatedUsersResponse,
  type TraceStats,
  type UserStats,
} from './api';
import { useDebouncedValue } from './hooks/useDebouncedValue';
import { LoginView } from './components/Layout/LoginView';
import { Sidebar } from './components/Layout/Sidebar';
import { TopBar } from './components/Layout/TopBar';
import { TracesPage } from './components/Traces/TracesPage';
import { UsersPage } from './components/Users/UsersPage';
import { GiftCodesPage } from './components/GiftCodes/GiftCodesPage';

const VALID_SECTIONS: AdminSection[] = ['traces', 'users', 'gifts'];

function readInitialSection(): AdminSection {
  const hash = window.location.hash.replace(/^#/, '') as AdminSection;
  return VALID_SECTIONS.includes(hash) ? hash : 'traces';
}

export function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const [section, setSection] = useState<AdminSection>(readInitialSection);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Global lightweight summary (for sidebar badges, server-calculated)
  const [summary, setSummary] = useState<AdminSummary | null>(null);

  // Traces state (lazy-loaded only when section === 'traces')
  const [traces, setTraces] = useState<LLMTrace[]>([]);
  const [traceStats, setTraceStats] = useState<TraceStats | null>(null);
  const [tracesTotal, setTracesTotal] = useState(0);
  const [tracesLimit, setTracesLimit] = useState(25);
  const [tracesOffset, setTracesOffset] = useState(0);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [traceStatus, setTraceStatus] = useState('');
  const [traceSearch, setTraceSearch] = useState('');
  const [traceUserId, setTraceUserId] = useState('');
  const [traceUsername, setTraceUsername] = useState('');
  const debouncedTraceSearch = useDebouncedValue(traceSearch, 300);

  // Users state (lazy-loaded only when section === 'users')
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [userStats, setUserStats] = useState<UserStats | null>(null);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersLimit, setUsersLimit] = useState(25);
  const [usersOffset, setUsersOffset] = useState(0);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [userLlmFilter, setUserLlmFilter] = useState('all');
  const [userPlanFilter, setUserPlanFilter] = useState('all');
  const [userActivityFilter, setUserActivityFilter] = useState('all');
  const [userSortBy, setUserSortBy] = useState('last_active');
  const debouncedUserSearch = useDebouncedValue(userSearch, 300);

  const abortRef = useRef<AbortController | null>(null);

  const selectSection = useCallback((next: AdminSection) => {
    setSection(next);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, '', `#${next}`);
    }
  }, []);

  // Reset pagination to page 1 when filters change
  useEffect(() => {
    setTracesOffset(0);
  }, [traceStatus, debouncedTraceSearch, traceUserId, tracesLimit]);

  useEffect(() => {
    setUsersOffset(0);
  }, [debouncedUserSearch, userLlmFilter, userPlanFilter, userActivityFilter, userSortBy, usersLimit]);

  // Load ONLY lightweight summary + active section data (lazy loading)
  const loadActiveSection = useCallback(async () => {
    if (!authed) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const { signal } = ctrl;

    try {
      const summaryPromise = apiFetch<AdminSummary>('/api/admin/summary', { signal });

      if (section === 'traces') {
        setTracesLoading(true);
        const filterQs = new URLSearchParams();
        if (traceStatus) filterQs.set('status', traceStatus);
        if (debouncedTraceSearch) filterQs.set('q', debouncedTraceSearch);
        if (traceUserId) filterQs.set('user_id', traceUserId);

        const listQs = new URLSearchParams(filterQs);
        listQs.set('limit', String(tracesLimit));
        listQs.set('offset', String(tracesOffset));

        const [sum, stats, tr] = await Promise.all([
          summaryPromise,
          apiFetch<TraceStats>(`/api/admin/traces/stats?${filterQs.toString()}`, { signal }),
          apiFetch<PaginatedTracesResponse>(`/api/admin/traces?${listQs.toString()}`, {
            signal,
          }),
        ]);
        setSummary(sum);
        setTraceStats(stats);
        setTraces(tr.traces);
        setTracesTotal(tr.total);
      } else if (section === 'users') {
        setUsersLoading(true);
        const userQs = new URLSearchParams({
          llm: userLlmFilter,
          plan: userPlanFilter,
          activity: userActivityFilter,
          sort: userSortBy,
          order: userSortBy === 'username' ? 'asc' : 'desc',
          limit: String(usersLimit),
          offset: String(usersOffset),
        });
        if (debouncedUserSearch) userQs.set('q', debouncedUserSearch);

        const [sum, stats, us] = await Promise.all([
          summaryPromise,
          apiFetch<UserStats>('/api/admin/users/stats', { signal }),
          apiFetch<PaginatedUsersResponse>(`/api/admin/users?${userQs.toString()}`, { signal }),
        ]);
        setSummary(sum);
        setUserStats(stats);
        setUsers(us.users);
        setUsersTotal(us.total);
      } else if (section === 'gifts') {
        const sum = await summaryPromise;
        setSummary(sum);
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if (e instanceof Error && e.message === 'UNAUTHORIZED') {
        setAuthed(false);
      }
    } finally {
      if (!signal.aborted) {
        setTracesLoading(false);
        setUsersLoading(false);
      }
    }
  }, [
    authed,
    section,
    tracesLimit,
    tracesOffset,
    traceStatus,
    debouncedTraceSearch,
    traceUserId,
    usersLimit,
    usersOffset,
    debouncedUserSearch,
    userLlmFilter,
    userPlanFilter,
    userActivityFilter,
    userSortBy,
  ]);

  useEffect(() => {
    void loadActiveSection();
    return () => abortRef.current?.abort();
  }, [loadActiveSection]);

  const handleToggleUserLLM = useCallback(
    async (userId: string, enabled: boolean, reason: string) => {
      const updated = await apiFetch<{
        user_id: string;
        llm_enabled: boolean;
        llm_disabled_reason: string;
        llm_updated_at: string;
      }>(`/api/admin/users/${encodeURIComponent(userId)}/llm-access`, {
        method: 'PATCH',
        body: JSON.stringify({ llm_enabled: enabled, reason }),
      });

      setUsers((prev) =>
        prev.map((u) =>
          u.id === userId
            ? {
                ...u,
                llm_enabled: updated.llm_enabled,
                llm_disabled_reason: updated.llm_disabled_reason,
                llm_updated_at: updated.llm_updated_at,
              }
            : u,
        ),
      );
      void loadActiveSection();
    },
    [loadActiveSection],
  );

  const handleOpenUserTraces = useCallback(
    (user: AdminUserItem) => {
      setTraceUserId(user.id);
      setTraceUsername(user.username);
      setTraceStatus('');
      setTraceSearch('');
      setTracesOffset(0);
      selectSection('traces');
    },
    [selectSection],
  );

  if (!authed) {
    return <LoginView onSuccess={() => setAuthed(true)} />;
  }

  return (
    <div className="min-h-screen bg-[#090b0f] text-slate-100 flex">
      <Sidebar
        active={section}
        onSelect={selectSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        badges={{
          traces: summary?.traces_total,
          users: summary?.total_users,
          gifts: summary?.active_gift_codes,
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          section={section}
          onLogout={() => {
            setToken(null);
            setAuthed(false);
          }}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        <main className="flex-1 p-4 lg:p-6 max-w-[1480px] w-full mx-auto">
          {section === 'traces' && (
            <TracesPage
              traces={traces}
              stats={traceStats}
              total={tracesTotal}
              limit={tracesLimit}
              offset={tracesOffset}
              loading={tracesLoading}
              status={traceStatus}
              search={traceSearch}
              userIdFilter={traceUserId}
              usernameFilter={traceUsername}
              onStatusChange={setTraceStatus}
              onSearchChange={setTraceSearch}
              onClearUserFilter={() => {
                setTraceUserId('');
                setTraceUsername('');
              }}
              onPageChange={setTracesOffset}
              onLimitChange={setTracesLimit}
            />
          )}

          {section === 'users' && (
            <UsersPage
              users={users}
              stats={userStats}
              total={usersTotal}
              limit={usersLimit}
              offset={usersOffset}
              loading={usersLoading}
              search={userSearch}
              llmFilter={userLlmFilter}
              planFilter={userPlanFilter}
              activityFilter={userActivityFilter}
              sortBy={userSortBy}
              onSearchChange={setUserSearch}
              onLlmFilterChange={setUserLlmFilter}
              onPlanFilterChange={setUserPlanFilter}
              onActivityFilterChange={setUserActivityFilter}
              onSortByChange={setUserSortBy}
              onPageChange={setUsersOffset}
              onLimitChange={setUsersLimit}
              onToggleLLM={handleToggleUserLLM}
              onOpenUserTraces={handleOpenUserTraces}
              onRefreshUsers={() => void loadActiveSection()}
            />
          )}

          {section === 'gifts' && (
            <GiftCodesPage onMutated={() => void loadActiveSection()} />
          )}
        </main>
      </div>
    </div>
  );
}
