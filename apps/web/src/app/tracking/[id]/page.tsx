import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  ensureDatabasesBootstrapped,
  lookupOrderTracking,
} from "@cc/database";
import {
  OrderTrackingDetailClient,
  type PublicOrderTrackingDetail,
} from "./OrderTrackingDetailClient";

export const dynamic = "force-dynamic";

function safeDecodeParam(raw: string): string {
  const value = String(raw || "").trim();
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const decodedId = safeDecodeParam(id);
  return {
    title: decodedId
      ? `Order ${decodedId} | Live Order Tracking`
      : "Order Tracking | Classic Concepts & Classic Edge 53",
    description: decodedId
      ? `Check live fabrication stage, courier partner, and delivery updates for order ${decodedId}.`
      : "Live order tracking for Classic Concepts and Classic Edge 53 orders.",
  };
}

export default async function OrderTrackingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await ensureDatabasesBootstrapped();
  const { id } = await params;
  const decodedId = safeDecodeParam(id);

  const h = await headers();
  const rawHost = (h.get("x-forwarded-host") || h.get("host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  const isTrackingHost =
    rawHost === "track.ccapl.cc" ||
    rawHost === "track.ccapl.in" ||
    rawHost.startsWith("track.");
  const portalHomeHref = isTrackingHost ? "/" : "/tracking";

  let initialTracking: PublicOrderTrackingDetail | null = null;
  if (decodedId) {
    const found = await lookupOrderTracking({
      orderInput: decodedId,
      incrementCounter: true,
    });
    if (found) {
      initialTracking = {
        orderId: found.orderId,
        orderno: found.orderno,
        brand: found.brand,
        brandLabel: found.brandLabel,
        itemsSummary: found.itemsSummary,
        itemname: found.itemname,
        qty: found.qty,
        orderstatus: found.orderstatus,
        dispatchdate: found.dispatchdate,
        salesperson: found.salesperson,
        courierName: found.courierName,
        awbNo: found.awbNo,
        providerCode: found.providerCode,
        providerName: found.providerName,
        awbNumber: found.awbNumber,
        providerTrackingUrl: found.providerTrackingUrl || null,
        publicTrackingUrl: found.publicTrackingUrl,
        shipmentStatus: found.shipmentStatus,
        estimatedDelivery: found.estimatedDelivery || null,
        updatedAt: found.updatedAt,
      };
    }
  }

  return (
    <OrderTrackingDetailClient
      requestedId={decodedId}
      initialTracking={initialTracking}
      portalHomeHref={portalHomeHref}
      isTrackingHost={isTrackingHost}
    />
  );
}
