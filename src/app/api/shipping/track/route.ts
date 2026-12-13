import { NextRequest, NextResponse } from "next/server";
import { getOrderByNumber } from "@/lib/data/store";
import {
  getCourierAdapter,
  getShipmentStatusLabel,
  type CourierProviderName,
  type TrackingResult,
} from "@/lib/shipping";
import type { Shipment } from "@/types/database";

function resolveShipmentRecord(
  raw: Shipment | Shipment[] | null | undefined
): Shipment | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return raw[0] ?? null;
  }
  return raw;
}

function toCourierProvider(
  provider: Shipment["provider"]
): CourierProviderName | undefined {
  if (
    provider === "shiprocket" ||
    provider === "delhivery" ||
    provider === "bluedart"
  ) {
    return provider;
  }
  return undefined;
}

export async function GET(request: NextRequest) {
  const orderNumber =
    request.nextUrl.searchParams.get("orderNumber")?.trim() ?? "";

  if (!orderNumber) {
    return NextResponse.json(
      { error: "Please provide an orderNumber query parameter." },
      { status: 400 }
    );
  }

  const order = await getOrderByNumber(orderNumber);
  if (!order) {
    return NextResponse.json(
      { error: `No order found with number "${orderNumber}".` },
      { status: 404 }
    );
  }

  const rawShipment = resolveShipmentRecord(
    order.shipment as Shipment | Shipment[] | null | undefined
  );

  let enrichedShipment: Record<string, unknown> | null = null;

  if (rawShipment) {
    let tracking: TrackingResult | null = null;
    if (rawShipment.awb_code) {
      try {
        const adapter = getCourierAdapter(
          toCourierProvider(rawShipment.provider)
        );
        tracking = await adapter.getTracking(rawShipment.awb_code, {
          status: rawShipment.status,
          estimatedDelivery: rawShipment.estimated_delivery,
          courierName: rawShipment.courier_name,
          destinationCity: order.shipping_address?.city ?? null,
        });
      } catch {
        tracking = null;
      }
    }

    const status = tracking?.currentStatus ?? rawShipment.status;
    const awbCode = tracking?.awbCode ?? rawShipment.awb_code;
    const courierName = tracking?.courierName ?? rawShipment.courier_name;
    const trackingUrl = tracking?.trackingUrl ?? rawShipment.tracking_url;
    const estimatedDelivery =
      tracking?.estimatedDelivery ?? rawShipment.estimated_delivery;

    enrichedShipment = {
      provider: tracking?.provider ?? rawShipment.provider,
      shipmentId: rawShipment.shipment_id,
      awbCode,
      awb_code: awbCode,
      courierName,
      courier_name: courierName,
      trackingUrl,
      tracking_url: trackingUrl,
      status,
      statusLabel: tracking?.statusLabel ?? getShipmentStatusLabel(status),
      estimatedDelivery,
      estimated_delivery: estimatedDelivery,
      events: tracking?.events ?? [],
      demoMode: tracking?.demoMode ?? true,
      updatedAt: rawShipment.updated_at,
    };
  }

  // Strictly omit private COGS and street-level shipping address fields
  const sanitizedItems = (order.items ?? []).map((item) => ({
    id: item.id,
    productId: item.product_id,
    variantId: item.variant_id,
    title: item.title,
    colorName: item.color_name,
    sku: item.sku,
    quantity: item.quantity,
    unitPriceInr: item.unit_price_inr,
    fallPicoAdded: item.fall_pico_added,
    blouseStitchingAdded: item.blouse_stitching_added,
    customizationFeeInr: item.customization_fee_inr,
    lineTotalInr: item.line_total_inr,
    imageUrl: item.image_url,
  }));

  return NextResponse.json({
    orderNumber: order.order_number,
    orderStatus: order.order_status,
    paymentStatus: order.payment_status,
    customerName: order.customer_name,
    city: order.shipping_address?.city ?? "",
    state: order.shipping_address?.state ?? "",
    totalInr: order.total_inr,
    createdAt: order.created_at,
    items: sanitizedItems,
    shipment: enrichedShipment,
  });
}
