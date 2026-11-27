import { cache } from "react";
import { cookies, headers } from "next/headers";
import {
  SESSION_COOKIE_NAME,
  getSessionUserByToken,
  getSetupStatus,
  type AuthenticatedUser,
} from "@cc/auth";
import { ensureBackgroundWorkersRunning } from "@cc/workers";

export const getCachedSetupStatus = cache(async () => {
  ensureBackgroundWorkersRunning();
  return getSetupStatus();
});

export const getCurrentUser = cache(async (): Promise<AuthenticatedUser | null> => {
  ensureBackgroundWorkersRunning();
  const cookieStore = await cookies();
  let token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    const hdrs = await headers();
    const authHeader = hdrs.get("authorization") || hdrs.get("Authorization") || "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      token = authHeader.slice(7).trim();
    }
  }
  return getSessionUserByToken(token);
});

export const getAppBootContext = cache(async () => {
  ensureBackgroundWorkersRunning();
  const [setup, user] = await Promise.all([
    getCachedSetupStatus(),
    getCurrentUser(),
  ]);
  return { setup, user };
});
