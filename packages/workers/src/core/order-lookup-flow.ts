import crypto from "node:crypto";
import {
  extractExplicitProductOrModelCodes,
  getRawLibSqlClient,
  lookupCustomerOrdersAcrossEcosystem,
  resolvePublicTrackingOrigin,
  searchEcosystemItems,
  type OrderTrackingRecord,
} from "@cc/database";
import {
  formatWhatsAppOutboundText,
  getCachedEcosystemCatalog,
  sendWhatsAppCloudMessage,
} from "@cc/connections";
import { socketHub } from "@cc/sockets";
import { scheduleSandboxDeliveryReceipt } from "./message-receipts";

const STRICT_ORDER_KEYWORD_RE =
  /\b(order\s*(?:id|no|number|#)|awb|tracking|docket|lr\s*no|consignment|waybill|invoice|shipment\s*(?:id|no|number|#))\b/i;
const PRODUCT_SKU_PREFIX_RE = /^(?:CE53-|CCP\d|CC-(?:POD|ACA|ATR|CH|TB|DSP|BX))/i;

export function humanizeShipmentStatus(status: string): string {
  switch (status) {
    case "ORDER_CONFIRMED":
      return "Order Confirmed (Queued for Workshop)";
    case "IN_PRODUCTION":
      return "In Production / Fabrication";
    case "READY_FOR_DISPATCH":
      return "Ready & Packed for Dispatch";
    case "DISPATCHED":
      return "Dispatched via Courier";
    case "IN_TRANSIT":
      return "In Transit";
    case "OUT_FOR_DELIVERY":
      return "Out for Delivery Today";
    case "DELIVERED":
      return "Delivered";
    default:
      return status.replace(/_/g, " ");
  }
}

export function formatOrderStatusWhatsAppMessage(order: OrderTrackingRecord): string {
  const lines = [
    `*Order Status: #${order.orderId}* (${order.brandLabel})`,
    `• *Current Stage:* ${humanizeShipmentStatus(order.shipmentStatus)}`,
  ];
  if (order.itemsSummary) {
    lines.push(`• *Items:* ${order.itemsSummary}`);
  }
  if (order.providerName && order.providerCode !== "WORKSHOP") {
    lines.push(
      `• *Courier:* ${order.providerName}${order.awbNumber ? ` (AWB: *${order.awbNumber}*)` : ""}`
    );
  }
  if (order.estimatedDelivery) {
    lines.push(`• *Expected Delivery:* ${order.estimatedDelivery}`);
  }
  lines.push(``, `Live Tracking Link:\n${order.publicTrackingUrl}`);
  return formatWhatsAppOutboundText(lines.join("\n"));
}

export function extractOrderLookupCandidate(rawText: string): {
  explicitOrderId: string | null;
  asksAboutOrder: boolean;
  hasExplicitOrderKeyword: boolean;
} {
  const trimmed = rawText.trim();
  const textWithoutUrls = trimmed.replace(/https?:\/\/\S+/gi, " ").trim();
  const lower = textWithoutUrls.toLowerCase();

  const hasExplicitOrderKeyword =
    /\b(order|orders|track|tracking|dispatch|dispatched|delivery|delivered|shipment|shipped|courier|awb|docket|lr\s*no|invoice)\b/i.test(
      lower
    );

  // Never let bare product/model codes (e.g. CCP054, CCP-054, CE53-JW300) trigger Order Tracker
  // unless the customer also used an explicit order/tracking keyword.
  const productModelCodes = extractExplicitProductOrModelCodes(textWithoutUrls);
  if (!hasExplicitOrderKeyword && productModelCodes.length > 0) {
    return {
      explicitOrderId: null,
      asksAboutOrder: false,
      hasExplicitOrderKeyword: false,
    };
  }

  // Match branded order numbers like CC-1089, CC-ABC123, CE53-401, CE-202, ORD-991, or #CC1089
  const brandedMatch = textWithoutUrls.match(
    /\b((?:CC|CE53|CE|ORD)-[A-Z0-9-]{3,18})\b/i
  );
  if (brandedMatch?.[1] && (hasExplicitOrderKeyword || !productModelCodes.length)) {
    const codeNorm = brandedMatch[1].toLowerCase().replace(/[^a-z0-9]/g, "");
    const isAlsoProductModel = productModelCodes.some((c) => c === codeNorm);
    if (!isAlsoProductModel || hasExplicitOrderKeyword) {
      return {
        explicitOrderId: brandedMatch[1].toUpperCase(),
        asksAboutOrder: true,
        hasExplicitOrderKeyword,
      };
    }
  }

  // Match "order #12345" or "order id: ABC123"
  const labeledMatch = textWithoutUrls.match(
    /\b(?:order\s*(?:id|no|number|#)|awb|docket|lr\s*no)\s*[:#-]?\s*([A-Z0-9-]{4,22})\b/i
  );
  if (labeledMatch?.[1] && /\d/.test(labeledMatch[1])) {
    return {
      explicitOrderId: labeledMatch[1].toUpperCase(),
      asksAboutOrder: true,
      hasExplicitOrderKeyword: true,
    };
  }

  // Match standalone "#10482" or standalone short code if user only typed an order/model token
  const hashMatch = textWithoutUrls.match(/^#?([A-Z]{0,4}-?\d{4,14}|[A-Z0-9]{6,10})$/i);
  if (
    hashMatch?.[1] &&
    /\d/.test(hashMatch[1]) &&
    !/^\d{10}$/.test(hashMatch[1]) // don't confuse a 10-digit Indian mobile number with an order ID
  ) {
    return {
      explicitOrderId: hashMatch[1].toUpperCase(),
      asksAboutOrder: true,
      hasExplicitOrderKeyword: false,
    };
  }

  const asksAboutOrder =
    /\b(where\s+is\s+my\s+order|order\s+status|track\s+(?:my\s+)?order|dispatch\s+status|delivery\s+status|shipment\s+status|tracking\s+link|check\s+my\s+order)\b/i.test(
      lower
    );

  return {
    explicitOrderId: null,
    asksAboutOrder,
    hasExplicitOrderKeyword: asksAboutOrder || hasExplicitOrderKeyword,
  };
}

/**
 * Direct Order ID and Order Status Ecosystem Lookup (:3002, :3003, :3007).
 * Strictly scoped to orders belonging to the customer's own mobile number.
 * Runs BEFORE ACRIO with 0 AI credits when a matching order or explicit order query applies,
 * and seamlessly yields back to ACRIO product search if a bare token has no matching order on this phone.
 */
export async function handleDirectOrderLookupIfApplicable(params: {
  conversationId: string;
  customerPhone: string;
  inboundText: string;
  isHandledByAcrio: boolean;
}): Promise<boolean> {
  const orderDetection = extractOrderLookupCandidate(params.inboundText);
  if (
    !params.isHandledByAcrio ||
    (!orderDetection.explicitOrderId && !orderDetection.asksAboutOrder)
  ) {
    return false;
  }

  const conv = getRawLibSqlClient("conversations");
  const ecosystemLookup = await lookupCustomerOrdersAcrossEcosystem({
    orderInput: orderDetection.explicitOrderId || undefined,
    customerPhone: params.customerPhone,
    restrictToCustomerPhone: true,
  });

  const primaryOrder =
    ecosystemLookup.exactMatch ||
    (!orderDetection.explicitOrderId ? ecosystemLookup.phoneOrders[0] : null);

  if (!primaryOrder && !orderDetection.hasExplicitOrderKeyword) {
    // Bare model/SKU/product ID (such as CCP054 or XYZ123) that matched no order under this customer's phone:
    // hand back to ACRIO / product catalog search instead of claiming an order does not exist.
    return false;
  }

  // If no order matched under this phone and the customer did not use strict order-tracking keywords
  // (e.g. "delivery time for CE53-JW300?"), check whether the candidate matches a catalog SKU/product.
  if (
    !primaryOrder &&
    orderDetection.explicitOrderId &&
    !STRICT_ORDER_KEYWORD_RE.test(params.inboundText)
  ) {
    if (PRODUCT_SKU_PREFIX_RE.test(orderDetection.explicitOrderId)) {
      return false;
    }
    try {
      const cat = await getCachedEcosystemCatalog();
      const candNorm = orderDetection.explicitOrderId.toLowerCase().replace(/[^a-z0-9]/g, "");
      const skuHits = searchEcosystemItems(cat.allItems || [], orderDetection.explicitOrderId, 3);
      const exactCatalogMatch = skuHits.some((it) => {
        const hay = `${it.sku || ""} ${it.slug || ""}`.toLowerCase().replace(/[^a-z0-9]/g, "");
        return Boolean(candNorm) && (hay.includes(candNorm) || candNorm.includes(hay));
      });
      if (exactCatalogMatch || skuHits.length > 0) {
        return false;
      }
    } catch {
      // Fall back to standard order lookup reply if catalog lookup fails transiently
    }
  }

  let orderReply = "";
  let ctaButton: { label: string; url: string; footerText?: string } | undefined;

  if (primaryOrder) {
    orderReply = formatOrderStatusWhatsAppMessage(primaryOrder);
    if (
      !orderDetection.explicitOrderId &&
      ecosystemLookup.phoneOrders.length > 1
    ) {
      const extraLines = ecosystemLookup.phoneOrders
        .slice(1, 4)
        .map(
          (o) =>
            `• *#${o.orderId}* (${humanizeShipmentStatus(o.shipmentStatus)}): ${o.publicTrackingUrl}`
        )
        .join("\n");
      orderReply = `${orderReply}\n\n*Other recent orders on your number:*\n${extraLines}`;
    }
    ctaButton = {
      label: "Track Order",
      url: primaryOrder.publicTrackingUrl,
      footerText: primaryOrder.brandLabel,
    };
  } else if (orderDetection.explicitOrderId) {
    const otherOrdersHint =
      ecosystemLookup.phoneOrders.length > 0
        ? `\n\nHowever, we found ${ecosystemLookup.phoneOrders.length === 1 ? "this order" : "these orders"} linked to your WhatsApp number:\n${ecosystemLookup.phoneOrders
            .slice(0, 3)
            .map(
              (o) =>
                `• *#${o.orderId}* (${humanizeShipmentStatus(o.shipmentStatus)}): ${o.publicTrackingUrl}`
            )
            .join("\n")}`
        : "";
    orderReply = formatWhatsAppOutboundText(
      `I checked Classic Concepts and Classic Edge 53 for order *#${orderDetection.explicitOrderId}* under your WhatsApp number, and could not find a matching dispatch record yet.${otherOrdersHint}\n\nPlease double-check the Order ID on your invoice/confirmation email, or reply *"talk to team"* and our dispatch desk will verify it for you right away.`
    );
    ctaButton = {
      label: "Track Order",
      url: resolvePublicTrackingOrigin(),
      footerText: "Classic Concepts & Classic Edge 53",
    };
  } else {
    orderReply = formatWhatsAppOutboundText(
      `Please share your *Order ID* (for example *CC-1089* or *CE53-401*), and I will look up your live production or courier status immediately!\n\nYou can also check anytime on our tracking portal:\n${resolvePublicTrackingOrigin()}`
    );
    ctaButton = {
      label: "Open Tracking",
      url: resolvePublicTrackingOrigin(),
    };
  }

  const sendRes = await sendWhatsAppCloudMessage({
    toPhone: params.customerPhone,
    bodyText: orderReply,
    ctaButton,
    simulateAsyncDelivery: true,
  });
  const orderMsgId = `msg_ord_${crypto.randomUUID().slice(0, 8)}`;
  const replyIso = new Date().toISOString();
  await conv.batch(
    [
      {
        sql: `INSERT INTO messages (
          id, conversation_id, direction, sender_type, sender_name, message_type,
          billing_category, body, wa_message_id, delivery_status, created_at
        ) VALUES (?, ?, 'OUTBOUND', 'AUTOMATION', 'Order Tracker', 'TEXT', 'FREE_CHAT', ?, ?, ?, ?)`,
        args: [
          orderMsgId,
          params.conversationId,
          orderReply,
          sendRes.waMessageId,
          sendRes.deliveryStatus,
          replyIso,
        ],
      },
      {
        sql: `UPDATE conversations
              SET smart_category = 'Order & Delivery',
                  unread_count = 0,
                  waiting_since = NULL,
                  last_message_preview = ?,
                  last_message_at = ?
              WHERE id = ?`,
        args: [orderReply.slice(0, 140), replyIso, params.conversationId],
      },
    ],
    "write"
  );
  if (sendRes.ok && sendRes.mode === "SANDBOX_SIMULATOR") {
    scheduleSandboxDeliveryReceipt({
      conversationId: params.conversationId,
      messageId: orderMsgId,
      waMessageId: sendRes.waMessageId,
    });
  }
  socketHub.emit("message:new", {
    conversationId: params.conversationId,
    senderName: "Order Tracker",
    text: orderReply,
  });
  return true;
}
