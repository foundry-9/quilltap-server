"use client";

import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import { QueryProvider } from "@/components/providers/query-provider";
import { RealtimeProvider } from "./realtime-provider";
import { TagStyleProvider } from "./tag-style-provider";
import { QuickHideProvider } from "./quick-hide-provider";

import { ContentWidthProvider } from "./content-width-provider";
import { TouchReturnProvider } from "./touch-return-provider";
import { AvatarDisplayProvider } from "./avatar-display-provider";
import { InspectProvider } from '@/components/theme-inspect/InspectProvider';
import { ThemeProvider } from "./theme-provider";
import { useInstanceReady } from "@/lib/hooks/use-instance-ready";

// ============================================================================
// SESSION TYPES
// ============================================================================

export interface SessionUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
}

export interface Session {
  user: SessionUser;
  expires: string;
  /** This instance's workspace scope id; the saved tab layout is keyed by it (#663). */
  instanceId?: string | null;
}

export type SessionStatus = "loading" | "authenticated" | "unauthenticated";

export interface SessionContextValue {
  data: Session | null;
  status: SessionStatus;
  update: () => Promise<Session | null>;
}

// ============================================================================
// SESSION CONTEXT
// ============================================================================

const SessionContext = createContext<SessionContextValue | undefined>(undefined);

/**
 * Hook to access session data
 * Similar API to next-auth/react useSession
 */
export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error("useSession must be used within a SessionProvider");
  }
  return context;
}

// ============================================================================
// SESSION PROVIDER
// ============================================================================

interface CustomSessionProviderProps {
  children: ReactNode;
  refetchInterval?: number; // seconds
  refetchOnWindowFocus?: boolean;
}

function CustomSessionProvider({
  children,
  refetchInterval = 5 * 60, // 5 minutes default
  refetchOnWindowFocus = false,
}: CustomSessionProviderProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [serverNotReady, setServerNotReady] = useState(false);
  // The session route answers 503 before first-run setup and 423 while the
  // key is locked; ask only once the instance is ready (#649). Until then
  // the status stays "loading".
  const instanceReady = useInstanceReady();

  /**
   * After a failure that is not the server saying "not ready" or "locked":
   * keep a live session as it is (an authenticated workspace stays up while
   * the retry runs), otherwise stay "loading" until an answer comes.
   */
  const holdSessionWhileRetrying = useCallback(() => {
    console.debug("[Session] Session fetch failed; keeping a live session, else loading, while retrying");
    setStatus((prev) => (prev === "authenticated" ? prev : "loading"));
  }, []);

  const fetchSession = useCallback(async (): Promise<Session | null> => {
    try {
      // In single-user mode, session endpoint always returns the user
      const response = await fetch("/api/v1/session", {
        credentials: "include",
      });

      if (!response.ok) {
        // Any 5xx (server-side) puts us on the fast-retry path. 503 was the
        // original signal (pepper vault setup needed); 500/502/504/etc. also
        // happen during the startup window when subsystems aren't ready —
        // we want the same 5-second retry loop in all those cases so the UI
        // recovers as soon as the server is healthy, instead of waiting out
        // the 5-minute refetchInterval.
        // 423 is a locked instance awaiting its passphrase — the same
        // "not ready yet, ask again soon" case.
        if (response.status === 423 || (response.status >= 500 && response.status < 600)) {
          setSession(null);
          setStatus("loading");
          setServerNotReady(true);
          return null;
        }
        // Any other refusal (a 4xx) is the server's deliberate answer, and
        // asking every five seconds would only repeat it: retry on the slow
        // interval. A live session is kept, so one refused refetch does not
        // tear down the rail and workspace (#683).
        console.error("Failed to fetch session, will retry", { status: response.status });
        setServerNotReady(false);
        holdSessionWhileRetrying();
        return null;
      }
      setServerNotReady(false);

      const data = await response.json();

      if (data.user) {
        const newSession: Session = {
          user: data.user,
          expires: data.expires,
          instanceId: typeof data.instanceId === 'string' ? data.instanceId : null,
        };
        setSession(newSession);
        setStatus("authenticated");
        return newSession;
      } else {
        setSession(null);
        setStatus("unauthenticated");
        return null;
      }
    } catch (error) {
      // A thrown fetch is a network failure (the server restarting, a blip),
      // not an answer: like a 5xx, retry on the fast path. Never mark the user
      // unauthenticated for it — that drew the rail-less shell and dropped the
      // workspace until the five-minute refetch (#683).
      console.error("Failed to fetch session, retrying shortly:", error);
      holdSessionWhileRetrying();
      setServerNotReady(true);
      return null;
    }
  }, [holdSessionWhileRetrying]);

  // Initial fetch, once the instance is ready
  useEffect(() => {
    if (!instanceReady) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- session provider uses a bespoke 503-retry loop; not a simple fetch
    fetchSession();
  }, [instanceReady, fetchSession]);

  // Refetch on interval
  useEffect(() => {
    if (!instanceReady) return;
    if (refetchInterval > 0) {
      const intervalId = setInterval(() => {
        fetchSession();
      }, refetchInterval * 1000);

      return () => clearInterval(intervalId);
    }
  }, [instanceReady, refetchInterval, fetchSession]);

  // When the server answered 5xx or 423 (start-up still running, or the key
  // locked again since), retry more frequently so the session resolves
  // quickly once the server is healthy
  useEffect(() => {
    if (!instanceReady || !serverNotReady) return;

    const retryId = setInterval(() => {
      fetchSession();
    }, 5000); // retry every 5 seconds

    return () => clearInterval(retryId);
  }, [instanceReady, serverNotReady, fetchSession]);

  // Refetch on window focus
  useEffect(() => {
    if (!instanceReady || !refetchOnWindowFocus) return;

    const handleFocus = () => {
      fetchSession();
    };

    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [instanceReady, refetchOnWindowFocus, fetchSession]);

  const value: SessionContextValue = {
    data: session,
    status,
    update: fetchSession,
  };

  return (
    <SessionContext.Provider value={value}>
      {children}
    </SessionContext.Provider>
  );
}

// ============================================================================
// PROVIDERS WRAPPER
// ============================================================================

export function Providers({ children }: { children: React.ReactNode }) {
  // All client server-state runs through TanStack Query (the SWR -> TanStack
  // Query migration is complete; see
  // docs/developer/features/tanstack-query-migration.md).
  return (
    <QueryProvider>
      {/* Inside QueryProvider: it needs the QueryClient to invalidate against. */}
      <RealtimeProvider />
      <CustomSessionProvider
        refetchInterval={5 * 60}
        refetchOnWindowFocus={false}
      >
        <ThemeProvider>
          <InspectProvider>
          <TagStyleProvider>
            <QuickHideProvider>
                <ContentWidthProvider>
                  <TouchReturnProvider>
                    <AvatarDisplayProvider>
                      {children}
                    </AvatarDisplayProvider>
                  </TouchReturnProvider>
                </ContentWidthProvider>
            </QuickHideProvider>
          </TagStyleProvider>
          </InspectProvider>
        </ThemeProvider>
      </CustomSessionProvider>
    </QueryProvider>
  );
}
