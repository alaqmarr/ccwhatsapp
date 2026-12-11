import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  ensureDatabasesBootstrapped,
  lookupOrderTracking,
} from "@cc/database";
import { TrackingPortalClient } from "./TrackingPortalClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Track Your Order | Classic Concepts & Classic Edge 53",
  description:
    "Enter your Classic Concepts or Classic Edge 53 Order ID to check live courier delivery status.",
};

export default async function PublicOrderTrackingPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; notfound?: string }>;
}) {
  const [sp, h] = await Promise.all([searchParams, headers()]);
  const rawOrder = String(sp?.order || "").trim();
  const notFoundFlag = sp?.notfound === "1";

  let initialTracking = null;
  if (rawOrder && !notFoundFlag) {
    await ensureDatabasesBootstrapped();
    const found = await lookupOrderTracking({
      orderInput: rawOrder,
      incrementCounter: false,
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

  const rawHost = (h.get("x-forwarded-host") || h.get("host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  const isTrackingHost =
    rawHost === "track.ccapl.cc" ||
    rawHost === "track.ccapl.in" ||
    rawHost.startsWith("track.");

  return (
    <TrackingPortalClient
      initialOrderId={rawOrder}
      initialNotFound={notFoundFlag || (Boolean(rawOrder) && !initialTracking)}
      initialTracking={initialTracking}
      isTrackingHost={isTrackingHost}
    />
  );
}
