import { closeAllPostgresPools, ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import {
  dispatchExpoPushToStaff,
  executeMultiDatabaseBackup,
} from "@cc/connections";
import {
  claimPendingJobs,
  completeJob,
  enqueueJob,
  failJob,
  recordWorkerHeartbeat,
  requeueStaleProcessingJobs,
  type QueuedJob,
} from "@cc/queue";
import { socketHub } from "@cc/sockets";
import { requeueStaleStaffNoteJobs, runStaffNoteAnswerJob } from "@cc/workers/staff-notes";
import {
  executeBroadcastJob,
  processMarketingBroadcastQueue,
} from "./broadcast-processor";
import { processInboundAutomations } from "./inbound-ai-orchestrator";
import { processWhatsAppStatusReceiptsBatch } from "./message-receipts";
import {
  awaitPendingInboundAutomations,
  processWhatsAppWebhookPayload,
} from "@cc/workers/webhook/index";
import { checkAndEscalateWaitingChats } from "./wait-time-escalation";
import { checkAndSendDueTaskReminders } from "./task-reminders";
import { checkAndSendDailyShiftDigest } from "./shift-digest";
import { checkAndRemindUnseenClientMessages } from "./unseen-message-reminders";
import { getCurrentIstDateAndTime } from "./time-ist";

const ACTIVE_BROADCAST_POLL_MS = 2000;
const IDLE_BROADCAST_POLL_MS = 20000;

const globalWorkerRunner = globalThis as unknown as {
  __ccBackgroundWorkersStarted?: boolean;
  __ccPushBridgeAttached?: boolean;
  __ccWakeBridgeAttached?: boolean;
  __ccLastMidnightBackupDate?: string;
  __ccBroadcastLoopTimer?: ReturnType<typeof setTimeout> | null;
  __ccWorkerTimers?: ReturnType<typeof setInterval>[];
  __ccQueueDrainRunning?: boolean;
  __ccQueueDrainPending?: boolean;
  __ccBroadcastTickRunning?: boolean;
  __ccEscalationRunning?: boolean;
  __ccUnseenReminderRunning?: boolean;
  __ccBackupCronRunning?: boolean;
  __ccPruneRunning?: boolean;
  __ccLastIdleHeartbeatAtMs?: number;
};

/**
 * Clears any in-process worker timers so isolated tests (like Go PG wire tests)
 * do not race against leaked interval loops from earlier test files.
 */
export function stopBackgroundWorkersForTest(): void {
  if (globalWorkerRunner.__ccBroadcastLoopTimer) {
    clearTimeout(globalWorkerRunner.__ccBroadcastLoopTimer);
    globalWorkerRunner.__ccBroadcastLoopTimer = null;
  }
  for (const timer of globalWorkerRunner.__ccWorkerTimers || []) {
    clearInterval(timer);
  }
  globalWorkerRunner.__ccWorkerTimers = [];
  globalWorkerRunner.__ccBackgroundWorkersStarted = false;
  globalWorkerRunner.__ccQueueDrainRunning = false;
  globalWorkerRunner.__ccQueueDrainPending = false;
  globalWorkerRunner.__ccBroadcastTickRunning = false;
  globalWorkerRunner.__ccEscalationRunning = false;
  globalWorkerRunner.__ccUnseenReminderRunning = false;
  globalWorkerRunner.__ccBackupCronRunning = false;
  globalWorkerRunner.__ccPruneRunning = false;
}

/**
 * Stops background worker timers, waits up to `timeoutMs` for active ticks to finish,
 * and closes PostgreSQL pools cleanly before process exit.
 */
export async function gracefulShutdownBackgroundWorkers(
  timeoutMs = 4000
): Promise<void> {
  if (globalWorkerRunner.__ccBroadcastLoopTimer) {
    clearTimeout(globalWorkerRunner.__ccBroadcastLoopTimer);
    globalWorkerRunner.__ccBroadcastLoopTimer = null;
  }
  for (const timer of globalWorkerRunner.__ccWorkerTimers || []) {
    clearInterval(timer);
  }
  globalWorkerRunner.__ccWorkerTimers = [];
  globalWorkerRunner.__ccBackgroundWorkersStarted = false;

  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    const busy =
      Boolean(globalWorkerRunner.__ccQueueDrainRunning) ||
      Boolean(globalWorkerRunner.__ccBroadcastTickRunning) ||
      Boolean(globalWorkerRunner.__ccEscalationRunning) ||
      Boolean(globalWorkerRunner.__ccUnseenReminderRunning) ||
      Boolean(globalWorkerRunner.__ccBackupCronRunning) ||
      Boolean(globalWorkerRunner.__ccPruneRunning);
    if (!busy) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  await awaitPendingInboundAutomations(Math.min(2500, timeoutMs)).catch(() => {});
  await closeAllPostgresPools().catch(() => {});
}

function areInProcessWorkersDisabled(): boolean {
  const role = String(process.env.WORKER_ROLE || "").trim().toLowerCase();
  return (
    process.env.DISABLE_IN_PROCESS_WORKERS === "1" ||
    role === "web" ||
    role === "disabled"
  );
}

async function hasActiveOrDueBroadcasts(): Promise<boolean> {
  try {
    await ensureDatabasesBootstrapped();
    const mkt = getRawLibSqlClient("marketing");
    const nowIso = new Date().toISOString();
    const res = await mkt.execute({
      sql: `SELECT 1 FROM broadcasts
            WHERE status IN ('QUEUED', 'SENDING')
               OR (status = 'SCHEDULED' AND scheduled_for IS NOT NULL AND scheduled_for <= ?)
            LIMIT 1`,
      args: [nowIso],
    });
    return res.rows.length > 0;
  } catch {
    return false;
  }
}

function scheduleNextBroadcastTick(delayMs: number): void {
  if (globalWorkerRunner.__ccBroadcastLoopTimer) {
    clearTimeout(globalWorkerRunner.__ccBroadcastLoopTimer);
    globalWorkerRunner.__ccBroadcastLoopTimer = null;
  }
  const timer = setTimeout(() => {
    void runBroadcastQueueTick();
  }, delayMs);
  timer.unref();
  globalWorkerRunner.__ccBroadcastLoopTimer = timer;
}

async function runBroadcastQueueTick(): Promise<void> {
  if (!globalWorkerRunner.__ccBackgroundWorkersStarted || areInProcessWorkersDisabled()) {
    return;
  }
  if (globalWorkerRunner.__ccBroadcastTickRunning) {
    return;
  }
  globalWorkerRunner.__ccBroadcastTickRunning = true;
  let hasMore = false;
  try {
    let dispatched = 0;
    try {
      dispatched = await processMarketingBroadcastQueue();
    } catch (err) {
      console.error("[ccwhatsapp-worker] Broadcast tick failed:", err);
      dispatched = 0;
    }
    hasMore = dispatched > 0 || (await hasActiveOrDueBroadcasts());
  } finally {
    globalWorkerRunner.__ccBroadcastTickRunning = false;
    if (globalWorkerRunner.__ccBackgroundWorkersStarted && !areInProcessWorkersDisabled()) {
      scheduleNextBroadcastTick(
        hasMore ? ACTIVE_BROADCAST_POLL_MS : IDLE_BROADCAST_POLL_MS
      );
    }
  }
}

/**
 * Wakes up the adaptive broadcast queue loop immediately (for example when a broadcast
 * is created, resumed, or failed recipients are retried).
 */
export function triggerBroadcastQueueTick(): void {
  if (areInProcessWorkersDisabled()) {
    socketHub.emit("queue:updated", { reason: "broadcast_wake" });
    return;
  }
  if (!globalWorkerRunner.__ccBackgroundWorkersStarted) {
    ensureBackgroundWorkersRunning();
    return;
  }
  scheduleNextBroadcastTick(10);
}

/**
 * Triggers an immediate job queue drain in the local worker process, or broadcasts a
 * Redis-backed wakeup event to the dedicated worker process when running in web-only mode.
 */
export function triggerWorkerQueueDrain(): void {
  if (areInProcessWorkersDisabled()) {
    socketHub.emit("queue:updated", { reason: "queue_wake" });
    return;
  }
  if (!globalWorkerRunner.__ccBackgroundWorkersStarted) {
    ensureBackgroundWorkersRunning();
    return;
  }
  void drainPendingWorkerJobs().catch(() => {});
}

async function executeWorkerQueueJob(job: QueuedJob): Promise<void> {
  if (job.queueName === "backup:midnight_gdrive") {
    const source =
      job.payload.triggerSource === "MANUAL_DEV"
        ? "MANUAL_DEV"
        : "MIDNIGHT_CRON";
    const res = await executeMultiDatabaseBackup(source);
    if (!res.ok) throw new Error(res.detailsMessage);
  } else if (job.queueName === "whatsapp:broadcast") {
    await executeBroadcastJob(job.payload);
  } else if (job.queueName === "acrio:staff_note_answer") {
    await runStaffNoteAnswerJob(job.payload);
  } else if (job.queueName === "acrio:inbound_turn") {
    await processInboundAutomations(job.payload as any);
  } else if (job.queueName === "webhook:status_receipts") {
    const statuses = Array.isArray(job.payload.statuses)
      ? job.payload.statuses
      : [];
    await processWhatsAppStatusReceiptsBatch(statuses);
  } else if (job.queueName === "webhook:events") {
    await processWhatsAppWebhookPayload(
      job.payload.payload,
      String(job.payload.receivedAt || new Date().toISOString()),
      { asyncStatusReceipts: false }
    );
  }
}

function isInteractiveFastQueue(queueName: string): boolean {
  return (
    queueName === "webhook:events" ||
    queueName === "webhook:status_receipts" ||
    queueName === "acrio:inbound_turn" ||
    queueName === "acrio:staff_note_answer"
  );
}

/**
 * Processes pending jobs across queues (`webhook:events`, `acrio:inbound_turn`, `backup:midnight_gdrive`, `whatsapp:broadcast`, etc.)
 */
export async function drainPendingWorkerJobs(): Promise<number> {
  if (globalWorkerRunner.__ccQueueDrainRunning) {
    globalWorkerRunner.__ccQueueDrainPending = true;
    return 0;
  }
  globalWorkerRunner.__ccQueueDrainRunning = true;
  let totalProcessed = 0;

  try {
    do {
      globalWorkerRunner.__ccQueueDrainPending = false;
      const nowRecoverMs = Date.now();
      const lastRecoverMs = (globalWorkerRunner as unknown as { __ccLastStaleRecoverAtMs?: number }).__ccLastStaleRecoverAtMs ?? 0;
      if (nowRecoverMs - lastRecoverMs >= 30_000) {
        (globalWorkerRunner as unknown as { __ccLastStaleRecoverAtMs?: number }).__ccLastStaleRecoverAtMs = nowRecoverMs;
        await Promise.all([
          requeueStaleStaffNoteJobs().catch((err) => {
            console.error("[ccwhatsapp-worker] requeueStaleStaffNoteJobs failed:", err);
          }),
          requeueStaleProcessingJobs().catch((err) => {
            console.error("[ccwhatsapp-worker] requeueStaleProcessingJobs failed:", err);
            return 0;
          }),
        ]);
      }
      let processed = 0;

      for (let pass = 0; pass < 6; pass++) {
        const jobs = await claimPendingJobs(undefined, 12);
        if (jobs.length === 0) break;

        const fastJobs = jobs.filter((j) => isInteractiveFastQueue(j.queueName));
        const heavyJobs = jobs.filter((j) => !isInteractiveFastQueue(j.queueName));

        const runOne = async (job: QueuedJob) => {
          try {
            await executeWorkerQueueJob(job);
            await completeJob(job.id);
            processed++;
          } catch (err: any) {
            console.error("[ccwhatsapp-worker] Job failed:", job.queueName, job.id, err);
            await failJob(job, err?.message || "Worker job error").catch(() => {});
          }
        };

        for (let i = 0; i < fastJobs.length; i += 4) {
          await Promise.all(fastJobs.slice(i, i + 4).map(runOne));
        }
        for (const job of heavyJobs) {
          await runOne(job);
        }

        if (jobs.length < 12) break;
      }

      totalProcessed += processed;
      const nowBeatMs = Date.now();
      const shouldWriteBeat =
        processed > 0 ||
        !globalWorkerRunner.__ccLastIdleHeartbeatAtMs ||
        nowBeatMs - globalWorkerRunner.__ccLastIdleHeartbeatAtMs >= 30_000;
      if (shouldWriteBeat) {
        globalWorkerRunner.__ccLastIdleHeartbeatAtMs = nowBeatMs;
        await recordWorkerHeartbeat("cc-primary-worker", "ONLINE", processed, {
          lastCheckedAt: new Date(nowBeatMs).toISOString(),
        }).catch(() => {});
      }

      if (processed > 0) {
        socketHub.emit("queue:updated", { processed });
      }
    } while (globalWorkerRunner.__ccQueueDrainPending);
  } finally {
    globalWorkerRunner.__ccQueueDrainRunning = false;
  }

  return totalProcessed;
}

async function pruneOldJobs(): Promise<void> {
  if (globalWorkerRunner.__ccPruneRunning) return;
  globalWorkerRunner.__ccPruneRunning = true;
  try {
    await ensureDatabasesBootstrapped();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    try {
      const qDb = getRawLibSqlClient("queue_jobs");
      const completedCutoff = new Date(nowMs - 7 * 86400000).toISOString();
      const failedCutoff = new Date(nowMs - 30 * 86400000).toISOString();
      await qDb.execute({
        sql: `DELETE FROM jobs
              WHERE (status = 'COMPLETED' AND created_at < ?)
                 OR (status = 'FAILED' AND created_at < ?)`,
        args: [completedCutoff, failedCutoff],
      });
    } catch (err) {
      console.error("[ccwhatsapp-worker] Job prune failed:", err);
    }

    try {
      const authDb = getRawLibSqlClient("core_auth");
      await authDb.execute({
        sql: `DELETE FROM sessions WHERE expires_at <= ?`,
        args: [nowIso],
      });
    } catch (err) {
      console.error("[ccwhatsapp-worker] Session prune failed:", err);
    }
  } finally {
    globalWorkerRunner.__ccPruneRunning = false;
  }
}

/**
 * Idempotent in-process background daemon started automatically by the server:
 * 1. Runs adaptive safe anti-spam marketing broadcast loop (2s when active, 20s when idle).
 * 2. Drains LibSQL job queues every 6 seconds.
 * 3. Checks the Midnight IST Google Drive Backup schedule every 30 seconds.
 * 4. Periodically prunes old jobs and expired auth sessions.
 */
export function ensureBackgroundWorkersRunning(): void {
  if (areInProcessWorkersDisabled()) return;
  if (globalWorkerRunner.__ccBackgroundWorkersStarted) return;
  globalWorkerRunner.__ccBackgroundWorkersStarted = true;

  // Initial heartbeat
  void recordWorkerHeartbeat("midnight-gdrive-scheduler", "ONLINE", 0, {
    schedule: "Daily Midnight IST (Configurable in Dev Panel)",
  }).catch((err) => {
    console.error("[ccwhatsapp-worker] Initial heartbeat failed:", err);
  });
  void drainPendingWorkerJobs().catch((err) => {
    console.error("[ccwhatsapp-worker] Initial drain failed:", err);
  });
  void runBroadcastQueueTick().catch((err) => {
    console.error("[ccwhatsapp-worker] Initial broadcast tick failed:", err);
  });

  // Queue consumer loop (1.5s poll alongside instant Redis Pub/Sub queue_wake)
  const queueTimer = setInterval(() => {
    if (areInProcessWorkersDisabled()) return;
    void drainPendingWorkerJobs().catch((err) => {
      console.error("[ccwhatsapp-worker] Queue drain error:", err);
    });
  }, 1500);
  queueTimer.unref();

  // Automatic P0 -> P1 -> P2 customer wait-time escalation loop (every 15 seconds)
  const escalationTimer = setInterval(() => {
    if (areInProcessWorkersDisabled() || globalWorkerRunner.__ccEscalationRunning) return;
    globalWorkerRunner.__ccEscalationRunning = true;
    void checkAndEscalateWaitingChats()
      .catch((err) => {
        console.error("[ccwhatsapp-worker] Wait-time escalation error:", err);
      })
      .finally(() => {
        globalWorkerRunner.__ccEscalationRunning = false;
      });
  }, 15000);
  escalationTimer.unref();

  // Due-time staff follow-up task reminder & scheduled send check (every 10 seconds)
  void checkAndSendDueTaskReminders().catch((err) => {
    console.error("[ccwhatsapp-worker] Initial task reminder check failed:", err);
  });
  const taskReminderTimer = setInterval(() => {
    if (areInProcessWorkersDisabled()) return;
    void checkAndSendDueTaskReminders().catch((err) => {
      console.error("[ccwhatsapp-worker] Task reminder error:", err);
    });
  }, 10000);
  taskReminderTimer.unref();

  // Working-hours 1-hour unseen client message watcher (every 60 seconds)
  void checkAndRemindUnseenClientMessages().catch((err) => {
    console.error("[ccwhatsapp-worker] Initial unseen reminder check failed:", err);
  });
  const unseenReminderTimer = setInterval(() => {
    if (areInProcessWorkersDisabled() || globalWorkerRunner.__ccUnseenReminderRunning) return;
    globalWorkerRunner.__ccUnseenReminderRunning = true;
    void checkAndRemindUnseenClientMessages()
      .catch((err) => {
        console.error("[ccwhatsapp-worker] Unseen message reminder error:", err);
      })
      .finally(() => {
        globalWorkerRunner.__ccUnseenReminderRunning = false;
      });
  }, 60000);
  unseenReminderTimer.unref();

  // Midnight IST Google Drive Backup + Morning/Evening Shift Digest loop
  const backupTimer = setInterval(async () => {
    if (areInProcessWorkersDisabled() || globalWorkerRunner.__ccBackupCronRunning) return;
    globalWorkerRunner.__ccBackupCronRunning = true;
    try {
      void checkAndSendDailyShiftDigest().catch((err) => {
        console.error("[ccwhatsapp-worker] Daily shift digest error:", err);
      });
      await ensureDatabasesBootstrapped();
      const bill = getRawLibSqlClient("billing_ops");
      const authClient = getRawLibSqlClient("core_auth");
      const [res, extRes] = await Promise.all([
        bill.execute(`SELECT * FROM backup_settings WHERE id = 'default' LIMIT 1`),
        authClient
          .execute(`SELECT value_json FROM setup_state WHERE key = 'backup_schedule_ext' LIMIT 1`)
          .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      ]);
      const cfg = res.rows[0];
      if (!cfg || Number(cfg.enabled ?? 1) !== 1) return;

      let intervalHours = 24;
      const extRaw = extRes.rows[0]?.value_json ? String(extRes.rows[0].value_json) : "";
      if (extRaw) {
        try {
          const parsedExt = JSON.parse(extRaw) as { intervalHours?: unknown };
          const iv = Number(parsedExt?.intervalHours);
          if (iv === 0 || iv === 6 || iv === 12 || iv === 24 || iv === 168) {
            intervalHours = iv;
          }
        } catch {
          // ignore malformed schedule JSON
        }
      }

      const targetHour = Number(cfg.midnight_hour_ist ?? 0);
      const targetMinute = Number(cfg.midnight_minute_ist ?? 0);
      const { dateKey, hour, minute } = getCurrentIstDateAndTime();
      const nowMs = Date.now();
      const lastRunMs = cfg.last_run_at ? Date.parse(String(cfg.last_run_at)) : 0;
      const elapsedMs = Number.isFinite(lastRunMs) && lastRunMs > 0 ? nowMs - lastRunMs : Number.MAX_SAFE_INTEGER;
      const periodKey =
        intervalHours > 0 && intervalHours !== 24
          ? `${dateKey}:slot_${Math.floor(nowMs / (intervalHours * 3600 * 1000))}`
          : dateKey;

      const isDailyMatch =
        (intervalHours === 0 || intervalHours === 24) &&
        hour === targetHour &&
        minute === targetMinute &&
        globalWorkerRunner.__ccLastMidnightBackupDate !== dateKey;
      const isIntervalDue =
        intervalHours > 0 &&
        intervalHours !== 24 &&
        elapsedMs >= intervalHours * 3600 * 1000 &&
        globalWorkerRunner.__ccLastMidnightBackupDate !== periodKey;

      if (isDailyMatch || isIntervalDue) {
        globalWorkerRunner.__ccLastMidnightBackupDate = isIntervalDue ? periodKey : dateKey;
        await enqueueJob("backup:midnight_gdrive", {
          triggerSource: isIntervalDue ? `PERIODIC_${intervalHours}H` : "MIDNIGHT_CRON",
          dateKey: periodKey,
        });
        await drainPendingWorkerJobs();
      }

      await recordWorkerHeartbeat("midnight-gdrive-scheduler", "ONLINE", 0, {
        configuredTimeIst: `${String(targetHour).padStart(2, "0")}:${String(
          targetMinute
        ).padStart(2, "0")} IST`,
        enabled: Number(cfg.enabled ?? 1) === 1,
      });
    } catch (err) {
      console.error("[ccwhatsapp-worker] Backup scheduler error:", err);
    } finally {
      globalWorkerRunner.__ccBackupCronRunning = false;
    }
  }, 30000);
  backupTimer.unref();

  // Periodic queue & expired session hygiene
  void pruneOldJobs().catch((err) => {
    console.error("[ccwhatsapp-worker] Initial job prune failed:", err);
  });
  const pruneTimer = setInterval(() => {
    if (areInProcessWorkersDisabled()) return;
    void pruneOldJobs().catch((err) => {
      console.error("[ccwhatsapp-worker] Periodic job prune failed:", err);
    });
  }, 6 * 60 * 60 * 1000);
  pruneTimer.unref();

  globalWorkerRunner.__ccWorkerTimers = [
    queueTimer,
    escalationTimer,
    taskReminderTimer,
    unseenReminderTimer,
    backupTimer,
    pruneTimer,
  ];

  // Cross-process worker wakeup bridge via Redis Pub/Sub socketHub
  if (!globalWorkerRunner.__ccWakeBridgeAttached) {
    globalWorkerRunner.__ccWakeBridgeAttached = true;
    socketHub.subscribe((evt) => {
      if (areInProcessWorkersDisabled()) return;
      if (evt.type !== "queue:updated") return;
      const reason = String(
        (evt.payload as { reason?: unknown } | undefined)?.reason || ""
      );
      if (reason === "broadcast_wake") {
        scheduleNextBroadcastTick(10);
      } else if (reason === "queue_wake") {
        void drainPendingWorkerJobs().catch(() => {});
      }
    });
  }

  // Real-time mobile push notification bridge (Expo FCM / APNs)
  if (!globalWorkerRunner.__ccPushBridgeAttached) {
    globalWorkerRunner.__ccPushBridgeAttached = true;
    socketHub.subscribe((evt) => {
      const p = (evt.payload || {}) as Record<string, unknown>;
      if (
        evt.type === "message:new" &&
        String(p.direction || "") === "INBOUND" &&
        !p.silent
      ) {
        const assignedStaffId = p.assignedStaffId ? String(p.assignedStaffId) : "";
        const targetStaff =
          assignedStaffId && assignedStaffId !== "ACRIO"
            ? [assignedStaffId]
            : undefined;
        void dispatchExpoPushToStaff({
          staffIds: targetStaff,
          title: String(p.customerName || p.senderName || "New WhatsApp Message"),
          body: String(p.body || p.preview || "Sent a new message"),
          conversationId: p.conversationId ? String(p.conversationId) : "",
          kind: "message",
        }).catch(() => {});
      } else if (evt.type === "staff:mention" && p.staffId && !p.silent) {
        void dispatchExpoPushToStaff({
          staffIds: [String(p.staffId)],
          title: `${String(p.fromName || "Teammate")} mentioned you`,
          body: String(p.text || "Tagged you in a private team note"),
          conversationId: p.conversationId ? String(p.conversationId) : "",
          kind: "mention",
        }).catch(() => {});
      } else if (evt.type === "conversation:assigned") {
        const assignedTargetId = String(
          p.toStaffId || p.staffId || p.assignedStaffId || ""
        ).trim();
        if (assignedTargetId && assignedTargetId !== "ACRIO") {
          void dispatchExpoPushToStaff({
            staffIds: [assignedTargetId],
            title: "Chat assigned to you",
            body: String(p.customerName || "A customer chat needs your reply"),
            conversationId: p.conversationId ? String(p.conversationId) : "",
            kind: "assignment",
          }).catch(() => {});
        }
      } else if (evt.type === "callback:new") {
        const cbStaff = p.assignedStaffId ? String(p.assignedStaffId).trim() : "";
        void dispatchExpoPushToStaff({
          staffIds: cbStaff ? [cbStaff] : undefined,
          title: "New callback request",
          body: `${String(p.customerName || p.customerPhone || "Customer")} requested a call`,
          conversationId: p.conversationId ? String(p.conversationId) : "",
          kind: "callback",
        }).catch(() => {});
      }
    });
  }
}
