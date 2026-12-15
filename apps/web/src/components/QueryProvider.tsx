"use client";

import React, { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

function isNonRetryableClientError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? error.message
      : typeof error === "string"
      ? error
      : "";
  return /\b(401|403|404)\b|unauthorized|session expired|forbidden/i.test(msg);
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: "always",
        retry: (failureCount, error) => {
          if (isNonRetryableClientError(error)) return false;
          return failureCount < 2;
        },
        retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 4000),
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

const globalForQuery = globalThis as unknown as { __ccBrowserQueryClient?: QueryClient };

export function getBrowserQueryClient(): QueryClient {
  if (typeof window === "undefined") {
    return makeQueryClient();
  }
  if (!globalForQuery.__ccBrowserQueryClient) {
    globalForQuery.__ccBrowserQueryClient = makeQueryClient();
  }
  return globalForQuery.__ccBrowserQueryClient;
}

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => getBrowserQueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
