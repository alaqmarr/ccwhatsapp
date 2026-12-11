export interface TrainingExample {
  id: string;
  title: string;
  category: string;
  guidanceType: "INSTRUCTION" | "FIXED_ANSWER";
  customerQuestion: string;
  idealAnswer: string;
  doNotSay: string;
  productSlug: string;
  priority: "HIGH" | "NORMAL";
  isEnabled: boolean;
  createdByName: string;
  updatedAt: string;
}

export interface TrainingRule {
  id: string;
  title: string;
  ruleText: string;
  scope: "BOTH" | "CUSTOMER_CHAT" | "STAFF_COPILOT";
  isEnabled: boolean;
  createdByName: string;
  updatedAt: string;
}

export interface CtwaAdMapping {
  id: string;
  adSourceId: string;
  adHeadline: string;
  productSlug: string;
  productSku: string;
  productName: string;
  customPitch: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogProductOption {
  slug: string;
  name: string;
  sku: string | null;
  brandLabel: string;
  priceInr: number | null;
}

export interface RecentQuestionItem {
  id: string;
  conversationId: string;
  customerName: string;
  question: string;
  createdAt: string;
}

export interface SimTurn {
  role: "customer" | "assistant";
  text: string;
  meta?: {
    needsHumanHandoff?: boolean;
    smartCategory?: string;
    activeProduct?: string | null;
    productHistory?: string[];
  };
}

export interface CompanyDoc {
  id: string;
  slug: string;
  title: string;
  category: "COMPLIANCE" | "CATALOGUE" | "BANKING" | "COMPANY_PROFILE";
  docNumber: string;
  mediaId: string;
  waMediaId: string;
  mediaUrl: string;
  mediaType: string;
  fileName: string;
  mimeType: string;
  keywords: string;
  uploadedBy: string;
  updatedAt: string;
}

export interface WebsiteDoc {
  id: string;
  slug: string;
  title: string;
  source: string;
  sourceLabel: string;
  category: string;
  mediaUrl: string;
  mediaType: string;
  fileName: string;
}

export interface AiTrainingInitialData {
  canEdit?: boolean;
  examples: TrainingExample[];
  rules: TrainingRule[];
  adMappings?: CtwaAdMapping[];
  products: CatalogProductOption[];
  recentCustomerQuestions: RecentQuestionItem[];
  documents: CompanyDoc[];
  websiteDocuments: WebsiteDoc[];
}

export function formatRuleScopeLabel(scope: string): string {
  switch (scope) {
    case "BOTH":
      return "Customer Chats & Internal Notes";
    case "CUSTOMER_CHAT":
      return "Customer WhatsApp Replies";
    case "STAFF_COPILOT":
      return "Internal @ACRIO Notes";
    default:
      return scope;
  }
}

export function formatDocCategoryLabel(category: string): string {
  switch (category) {
    case "COMPLIANCE":
      return "Compliance";
    case "CATALOGUE":
      return "Catalogue / Price Sheet";
    case "BANKING":
      return "Banking";
    case "COMPANY_PROFILE":
      return "Company Profile";
    default:
      return category;
  }
}

export function slugifyDocTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function normalizeDocSlugInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "")
    .slice(0, 80);
}
