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
