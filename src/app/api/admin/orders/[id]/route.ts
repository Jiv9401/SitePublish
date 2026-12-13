import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { normalizeOrderRecord } from "@/lib/admin/analytics";
import { getDemoStoreMutable, recordAdminActivity } from "@/lib/data/store";
import {
  getCourierAdapter,
  resolveCourierProviderName,
} from "@/lib/shipping";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type {
  AccountingLedgerEntry,
  Order,
  OrderStatus,
  Shipment,
} from "@/types/database";

const VALID_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "pending",
  "paid",
  "confirmed",
  "packed",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
]);

const VALID_COD_CONFIRMATION_STATUSES = new Set(["confirmed", "cancelled"]);

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireStaffSession();
    const actorEmail = session.email ?? "admin@jivfashion.in";
    const { id } = await context.params;

    let body: {
      order_status?: unknown;
      cod_confirmation_status?: unknown;
      action?: unknown;
      provider?: unknown;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();

    if (body.action === "dispatch") {
      const requestedProvider =
        typeof body.provider === "string"
          ? body.provider.trim().toLowerCase()
          : "shiprocket";
      const providerName = resolveCourierProviderName(requestedProvider);
      const adapter = getCourierAdapter(providerName);
      const isShipmozo = requestedProvider === "shipmozo";

      if (isSupabaseConfigured()) {
        const admin = createSupabaseAdminClient();
        if (!admin) {
          return NextResponse.json(
            { error: "Supabase admin client not configured." },
            { status: 500 }
          );
        }

        const { data: orderData, error: fetchError } = await admin
          .from("orders")
          .select("*, items:order_items(*), shipment:shipments(*)")
          .eq("id", id)
          .maybeSingle();

        if (fetchError) {
          return NextResponse.json(
            { error: fetchError.message },
            { status: 500 }
          );
        }
        if (!orderData) {
          return NextResponse.json(
            { error: "Order not found." },
            { status: 404 }
          );
        }

        const order = normalizeOrderRecord(orderData as unknown as Order);

        const shipmentResult = await adapter.createShipment({
          orderId: order.id,
          orderNumber: order.order_number,
          customerName: order.customer_name,
          customerEmail: order.customer_email,
          customerPhone: order.customer_phone,
          shippingAddress: order.shipping_address,
          items: order.items.map((item) => ({
            title: item.title,
            sku: item.sku,
            quantity: item.quantity,
            unitPriceInr: item.unit_price_inr,
          })),
          totalInr: order.total_inr,
          paymentMode: order.payment_status === "captured" ? "prepaid" : "cod",
        });

        const courierDisplayName = isShipmozo
          ? "Shipmozo Aggregator Express"
          : shipmentResult.courierName;

        const shipmentPayload = {
          order_id: order.id,
          provider: shipmentResult.provider,
          shipment_id: shipmentResult.shipmentId,
          awb_code: shipmentResult.awbCode,
          courier_name: courierDisplayName,
          tracking_url: shipmentResult.trackingUrl,
          shipping_cost_inr: shipmentResult.shippingCostInr,
          status: shipmentResult.status,
          estimated_delivery: shipmentResult.estimatedDelivery,
          updated_at: nowIso,
        };

        let savedShipment: Shipment | null = null;

        if (order.shipment?.id) {
          const { data: updShip, error: shipErr } = await admin
            .from("shipments")
            .update(shipmentPayload)
            .eq("id", order.shipment.id)
            .select("*")
            .single();
          if (shipErr) {
            return NextResponse.json(
              { error: shipErr.message },
              { status: 500 }
            );
          }
          savedShipment = updShip as Shipment;
        } else {
          const { data: insShip, error: shipErr } = await admin
            .from("shipments")
            .insert(shipmentPayload)
            .select("*")
            .single();
          if (shipErr) {
            return NextResponse.json(
              { error: shipErr.message },
              { status: 500 }
            );
          }
          savedShipment = insShip as Shipment;
        }

        const { error: orderErr } = await admin
          .from("orders")
          .update({ order_status: "shipped", updated_at: nowIso })
          .eq("id", order.id);

        if (orderErr) {
          return NextResponse.json(
            { error: orderErr.message },
            { status: 500 }
          );
        }

        const { data: existingCourierLedger } = await admin
          .from("accounting_ledger")
          .select("id")
          .eq("order_id", order.id)
          .eq("entry_type", "courier_expense")
          .limit(1);

        let ledgerEntry: AccountingLedgerEntry | null = null;
        if (!existingCourierLedger || existingCourierLedger.length === 0) {
          const { data: insertedLedger } = await admin
            .from("accounting_ledger")
            .insert({
              entry_date: nowIso.slice(0, 10),
              order_id: order.id,
              order_number: order.order_number,
              entry_type: "courier_expense",
              category: "Courier & Insured Shipping",
              description: `${courierDisplayName} AWB ${shipmentResult.awbCode} — ${order.order_number}`,
              credit_inr: 0,
              debit_inr: shipmentResult.shippingCostInr,
              gst_component_inr: Math.round(
                (shipmentResult.shippingCostInr * 18) / 118
              ),
              payment_mode: "bank_transfer",
              reconciled: false,
            })
            .select("*")
            .maybeSingle();

          ledgerEntry = (insertedLedger as AccountingLedgerEntry | null) ?? null;
        }

        const updatedOrder: Order = {
          ...order,
          order_status: "shipped",
          shipment: savedShipment,
          updated_at: nowIso,
        };

        await recordAdminActivity({
          actor_email: actorEmail,
          action: "dispatched_order",
          section: "Orders & Dispatch",
          detail: `Dispatched ${order.order_number} via ${courierDisplayName} (AWB ${shipmentResult.awbCode}).`,
        });

        return NextResponse.json({
          order: updatedOrder,
          shipment: savedShipment,
          ledgerEntry,
        });
      }

      // Demo Store mode
      const demoStore = getDemoStoreMutable();
      const order = demoStore.orders.find((o) => o.id === id);
      if (!order) {
        return NextResponse.json(
          { error: "Order not found." },
          { status: 404 }
        );
      }

      const shipmentResult = await adapter.createShipment({
        orderId: order.id,
        orderNumber: order.order_number,
        customerName: order.customer_name,
        customerEmail: order.customer_email,
        customerPhone: order.customer_phone,
        shippingAddress: order.shipping_address,
        items: order.items.map((item) => ({
          title: item.title,
          sku: item.sku,
          quantity: item.quantity,
          unitPriceInr: item.unit_price_inr,
        })),
        totalInr: order.total_inr,
        paymentMode: order.payment_status === "captured" ? "prepaid" : "cod",
      });

      const courierDisplayName = isShipmozo
        ? "Shipmozo Aggregator Express"
        : shipmentResult.courierName;

      const savedShipment: Shipment = {
        id: order.shipment?.id ?? `shp-${randomUUID().slice(0, 8)}`,
        order_id: order.id,
        provider: shipmentResult.provider,
        shipment_id: shipmentResult.shipmentId,
        awb_code: shipmentResult.awbCode,
        courier_name: courierDisplayName,
        tracking_url: shipmentResult.trackingUrl,
        shipping_cost_inr: shipmentResult.shippingCostInr,
        status: shipmentResult.status,
        estimated_delivery: shipmentResult.estimatedDelivery,
        updated_at: nowIso,
      };

      order.shipment = savedShipment;
      order.order_status = "shipped";
      order.updated_at = nowIso;

      const hasCourierLedger = demoStore.ledger.some(
        (entry) =>
          entry.order_id === order.id && entry.entry_type === "courier_expense"
      );

      let ledgerEntry: AccountingLedgerEntry | null = null;
      if (!hasCourierLedger) {
        ledgerEntry = {
          id: `led-${randomUUID().slice(0, 8)}`,
          entry_date: nowIso.slice(0, 10),
          order_id: order.id,
          order_number: order.order_number,
          entry_type: "courier_expense",
          category: "Courier & Insured Shipping",
          description: `${courierDisplayName} AWB ${shipmentResult.awbCode} — ${order.order_number}`,
          credit_inr: 0,
          debit_inr: shipmentResult.shippingCostInr,
          gst_component_inr: Math.round(
            (shipmentResult.shippingCostInr * 18) / 118
          ),
          payment_mode: "bank_transfer",
          reconciled: false,
          created_at: nowIso,
        };
        demoStore.ledger.unshift(ledgerEntry);
      }

      await recordAdminActivity({
        actor_email: actorEmail,
        action: "dispatched_order",
        section: "Orders & Dispatch",
        detail: `Dispatched ${order.order_number} via ${courierDisplayName} (AWB ${shipmentResult.awbCode}).`,
      });

      return NextResponse.json({
        order,
        shipment: savedShipment,
        ledgerEntry,
      });
    }

    // COD Confirmation Status update
    if (body.cod_confirmation_status !== undefined) {
      const codStatus =
        typeof body.cod_confirmation_status === "string"
          ? body.cod_confirmation_status.trim()
          : "";

      if (!VALID_COD_CONFIRMATION_STATUSES.has(codStatus)) {
        return NextResponse.json(
          { error: "cod_confirmation_status must be 'confirmed' or 'cancelled'." },
          { status: 400 }
        );
      }

      const typedCodStatus = codStatus as "confirmed" | "cancelled";
      const explicitOrderStatus =
        typeof body.order_status === "string" &&
        VALID_ORDER_STATUSES.has(body.order_status.trim() as OrderStatus)
          ? (body.order_status.trim() as OrderStatus)
          : null;

      if (isSupabaseConfigured()) {
        const admin = createSupabaseAdminClient();
        if (!admin) {
          return NextResponse.json(
            { error: "Supabase admin client not configured." },
            { status: 500 }
          );
        }

        const { data: existingOrder, error: fetchErr } = await admin
          .from("orders")
          .select("id, order_number, order_status")
          .eq("id", id)
          .maybeSingle();

        if (fetchErr) {
          return NextResponse.json({ error: fetchErr.message }, { status: 500 });
        }
        if (!existingOrder) {
          return NextResponse.json({ error: "Order not found." }, { status: 404 });
        }

        const nextOrderStatus: OrderStatus =
          explicitOrderStatus ??
          (typedCodStatus === "cancelled"
            ? "cancelled"
            : existingOrder.order_status === "pending"
              ? "confirmed"
              : (existingOrder.order_status as OrderStatus));

        const { data: updated, error: updErr } = await admin
          .from("orders")
          .update({
            cod_confirmation_status: typedCodStatus,
            order_status: nextOrderStatus,
            updated_at: nowIso,
          })
          .eq("id", id)
          .select("*, items:order_items(*), shipment:shipments(*)")
          .single();

        if (updErr || !updated) {
          return NextResponse.json(
            { error: updErr?.message ?? "Failed to update COD order." },
            { status: 500 }
          );
        }

        await recordAdminActivity({
          actor_email: actorEmail,
          action: `cod_${typedCodStatus}`,
          section: "Orders & COD Safety",
          detail: `Marked COD order ${existingOrder.order_number} as ${typedCodStatus} (status: ${nextOrderStatus}).`,
        });

        return NextResponse.json({
          order: normalizeOrderRecord(updated as unknown as Order),
        });
      }

      const demoStore = getDemoStoreMutable();
      const order = demoStore.orders.find((o) => o.id === id);
      if (!order) {
        return NextResponse.json({ error: "Order not found." }, { status: 404 });
      }

      const nextOrderStatus: OrderStatus =
        explicitOrderStatus ??
        (typedCodStatus === "cancelled"
          ? "cancelled"
          : order.order_status === "pending"
            ? "confirmed"
            : order.order_status);

      order.cod_confirmation_status = typedCodStatus;
      order.order_status = nextOrderStatus;
      order.updated_at = nowIso;

      await recordAdminActivity({
        actor_email: actorEmail,
        action: `cod_${typedCodStatus}`,
        section: "Orders & COD Safety",
        detail: `Marked COD order ${order.order_number} as ${typedCodStatus} (status: ${nextOrderStatus}).`,
      });

      return NextResponse.json({ order });
    }

    // Standard order_status update
    const nextStatus =
      typeof body.order_status === "string"
        ? (body.order_status.trim() as OrderStatus)
        : null;

    if (!nextStatus || !VALID_ORDER_STATUSES.has(nextStatus)) {
      return NextResponse.json(
        {
          error:
            "Valid order_status, cod_confirmation_status, or action='dispatch' is required.",
        },
        { status: 400 }
      );
    }

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      const { data: updated, error: updErr } = await admin
        .from("orders")
        .update({ order_status: nextStatus, updated_at: nowIso })
        .eq("id", id)
        .select("*, items:order_items(*), shipment:shipments(*)")
        .maybeSingle();

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 500 });
      }
      if (!updated) {
        return NextResponse.json(
          { error: "Order not found." },
          { status: 404 }
        );
      }

      if (nextStatus === "delivered") {
        await admin
          .from("shipments")
          .update({ status: "delivered", updated_at: nowIso })
          .eq("order_id", id);
      }

      const normalized = normalizeOrderRecord(updated as unknown as Order);
      await recordAdminActivity({
        actor_email: actorEmail,
        action: "updated_order_status",
        section: "Orders & Fulfillment",
        detail: `Updated ${normalized.order_number} status to "${nextStatus}".`,
      });

      return NextResponse.json({ order: normalized });
    }

    const demoStore = getDemoStoreMutable();
    const order = demoStore.orders.find((o) => o.id === id);
    if (!order) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    order.order_status = nextStatus;
    order.updated_at = nowIso;
    if (nextStatus === "delivered" && order.shipment) {
      order.shipment.status = "delivered";
      order.shipment.updated_at = nowIso;
    }

    await recordAdminActivity({
      actor_email: actorEmail,
      action: "updated_order_status",
      section: "Orders & Fulfillment",
      detail: `Updated ${order.order_number} status to "${nextStatus}".`,
    });

    return NextResponse.json({ order });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to update order.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
