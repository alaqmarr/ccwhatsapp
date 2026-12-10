export interface MyLeadItem {
  id: string;
  sourceType: "OWNER_FORWARD" | "CALL_QUEUE" | "ASSIGNED_CHAT";
  customerName: string;
  customerPhone: string;
  sourceLabel: string;
  ownerOrAssignerName: string;
  staffId: string;
  staffName: string;
  title: string;
  body: string;
  status: string;
  priority: string;
  deliveryNote: string;
  attachmentCount: number;
  conversationId: string | null;
  callQueueId: string | null;
  createdAt: string;
}
