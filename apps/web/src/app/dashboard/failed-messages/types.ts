export type FailedReasonFilter =
  | "ALL"
  | "READY"
  | "WINDOW_CLOSED"
  | "MEDIA_ERROR"
  | "TEMPLATE_ERROR"
  | "MARKETING_LIMIT"
  | "OTHER";

export type FailedTypeFilter = "ALL" | "TEXT" | "TEMPLATE" | "MEDIA";

export type FailedRangeFilter = "24h" | "7d" | "30d" | "all";

export interface FailedMessageItem {
  id: string;
  conversationId: string;
  customerName: string;
  customerPhone: string;
  assignedStaffName: string | null;
  messageType: string;
  templateName: string | null;
  body: string;
  mediaType?: string;
  mediaUrl?: string;
  fileName?: string;
  senderName: string;
  errorCode: string;
  errorMessage: string;
  errorDetails: string;
  reasonCategory: string;
  windowExpiresAt: string | null;
  windowOpen: boolean;
  isTemplate: boolean;
  sentOutsidePortal: boolean;
  canRetry: boolean;
  recommendAsDocument: boolean;
  retryBlockedReason?: string;
  createdAt: string;
  createdAtIst: string;
}

export interface FailedMessagesSummary {
  totalFailed: number;
  retryableNow: number;
  windowClosedCount: number;
  mediaErrorCount: number;
  marketingLimitCount: number;
  templateErrorCount: number;
  otherErrorCount: number;
}

export interface FailedMessagesResponse {
  ok: boolean;
  range: FailedRangeFilter;
  items: FailedMessageItem[];
  canBulkRetry: boolean;
  summary: FailedMessagesSummary;
  error?: string;
}

export interface BulkRetryItemResult {
  messageId: string;
  conversationId?: string;
  customerName?: string;
  status: "SUCCEEDED" | "FAILED" | "SKIPPED";
  deliveryStatus?: string;
  error?: string;
}

export interface BulkRetryResponse {
  ok: boolean;
  totalRequested: number;
  succeededCount: number;
  failedCount: number;
  skippedCount: number;
  results: BulkRetryItemResult[];
  error?: string;
}

export type BulkRetryJobItemStage =
  | "QUEUED"
  | "PREPARING"
  | "COOLDOWN"
  | "SENDING"
  | "SENT"
  | "DELIVERED"
  | "READ"
  | "FAILED"
  | "SKIPPED";

export interface BulkRetryJobItem {
  messageId: string;
  conversationId: string;
  customerName: string;
  customerPhone: string;
  preview: string;
  messageType: string;
  stage: BulkRetryJobItemStage;
  sentMessageId?: string;
  waMessageId?: string | null;
  deliveryStatus?: string;
  error?: string;
  updatedAt: string;
}

export interface BulkRetryJob {
  id: string;
  createdByUserId: string;
  createdByName: string;
  status: "RUNNING" | "PAUSED" | "COMPLETED" | "CANCELLED" | "RATE_LIMITED_PAUSED";
  statusNote?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  currentIndex: number;
  cooldownSeconds: number;
  delayMinMs: number;
  delayMaxMs: number;
  asDocument: boolean;
  asDocumentForMediaErrors: boolean;
  counts: {
    total: number;
    queued: number;
    preparing: number;
    sending: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    skipped: number;
  };
  items: BulkRetryJobItem[];
}
