import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  extractPhoneLast10,
  normalizeIndianPhone,
} from "@/lib/auth/customer-session";
import {
  getBlockedNumbers,
  getCustomerEnquiries,
  getDemoStoreMutable,
  getOrders,
  recordAdminActivity,
} from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { BlockedNumber, CustomerEnquiry } from "@/types/database";

function formatNormalizedPhone(raw: string): {
  displayPhone: string;
  last10: string;
} {
  const normalized = normalizeIndianPhone(raw);
  if (normalized.valid) {
    return {
      displayPhone: `+91 ${normalized.last10.slice(0, 5)} ${normalized.last10.slice(5)}`,
      last10: normalized.last10,
    };
  }
  return {
    displayPhone: raw.trim(),
    last10: extractPhoneLast10(raw),
  };
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireStaffSession();
    const actorEmail = session.email ?? "admin@jivfashion.in";

    let body: {
      action?: unknown;
      phone?: unknown;
      reason?: unknown;
      id?: unknown;
      status?: unknown;
      message?: unknown;
      audience?: unknown;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "block_number") {
      const rawPhone = typeof body.phone === "string" ? body.phone.trim() : "";
      if (!rawPhone) {
        return NextResponse.json(
          { error: "phone is required." },
          { status: 400 }
        );
      }

      const { displayPhone, last10 } = formatNormalizedPhone(rawPhone);
      if (last10.length < 10) {
        return NextResponse.json(
          { error: "Enter a valid 10-digit mobile number to block." },
          { status: 400 }
        );
      }

      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim()
          : "Blocked by Atelier Admin";
      const nowIso = new Date().toISOString();

      let blockedNumber: BlockedNumber;

      if (isSupabaseConfigured()) {
        const admin = createSupabaseAdminClient();
        if (!admin) {
          return NextResponse.json(
            { error: "Supabase admin client not configured." },
            { status: 500 }
          );
        }

        const existing = await getBlockedNumbers();
        const duplicate = existing.find(
          (b) => extractPhoneLast10(b.phone) === last10
        );

        if (duplicate) {
          const { data, error } = await admin
            .from("blocked_numbers")
            .update({ reason, blocked_at: nowIso })
            .eq("id", duplicate.id)
            .select("*")
            .single();
          if (error || !data) {
            return NextResponse.json(
              { error: error?.message ?? "Failed to update blocked number." },
              { status: 500 }
            );
          }
          blockedNumber = data as BlockedNumber;
        } else {
          const { data, error } = await admin
            .from("blocked_numbers")
            .insert({
              phone: displayPhone,
              reason,
              blocked_at: nowIso,
            })
            .select("*")
            .single();
          if (error || !data) {
            return NextResponse.json(
              { error: error?.message ?? "Failed to block phone number." },
              { status: 500 }
            );
          }
          blockedNumber = data as BlockedNumber;
        }
      } else {
        const demoStore = getDemoStoreMutable();
        const existing = demoStore.blockedNumbers.find(
          (b) => extractPhoneLast10(b.phone) === last10
        );
        if (existing) {
          existing.reason = reason;
          existing.blocked_at = nowIso;
          blockedNumber = existing;
        } else {
          blockedNumber = {
            id: `blk-${randomUUID().slice(0, 8)}`,
            phone: displayPhone,
            reason,
            blocked_at: nowIso,
          };
          demoStore.blockedNumbers.unshift(blockedNumber);
        }
      }

      await recordAdminActivity({
        actor_email: actorEmail,
        action: "blocked_number",
        section: "Customers & Fraud Shield",
        detail: `Blocked ${blockedNumber.phone} (${reason}).`,
      });

      return NextResponse.json({ blockedNumber }, { status: 201 });
    }

    if (action === "unblock_number") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const rawPhone = typeof body.phone === "string" ? body.phone.trim() : "";
      const targetLast10 = rawPhone ? extractPhoneLast10(rawPhone) : "";

      if (!id && !targetLast10) {
        return NextResponse.json(
          { error: "id or phone is required to unblock." },
          { status: 400 }
        );
      }

      let removedPhone = rawPhone || id;

      if (isSupabaseConfigured()) {
        const admin = createSupabaseAdminClient();
        if (!admin) {
          return NextResponse.json(
            { error: "Supabase admin client not configured." },
            { status: 500 }
          );
        }

        if (id) {
          const { data: existing } = await admin
            .from("blocked_numbers")
            .select("phone")
            .eq("id", id)
            .maybeSingle();
          if (existing?.phone) removedPhone = existing.phone as string;
          const { error } = await admin
            .from("blocked_numbers")
            .delete()
            .eq("id", id);
          if (error) {
            return NextResponse.json({ error: error.message }, { status: 500 });
          }
        } else {
          const allBlocked = await getBlockedNumbers();
          const match = allBlocked.find(
            (b) => extractPhoneLast10(b.phone) === targetLast10
          );
          if (!match) {
            return NextResponse.json(
              { error: "Blocked number not found." },
              { status: 404 }
            );
          }
          removedPhone = match.phone;
          const { error } = await admin
            .from("blocked_numbers")
            .delete()
            .eq("id", match.id);
          if (error) {
            return NextResponse.json({ error: error.message }, { status: 500 });
          }
        }
      } else {
        const demoStore = getDemoStoreMutable();
        const index = demoStore.blockedNumbers.findIndex((b) =>
          id ? b.id === id : extractPhoneLast10(b.phone) === targetLast10
        );
        if (index === -1) {
          return NextResponse.json(
            { error: "Blocked number not found." },
            { status: 404 }
          );
        }
        removedPhone = demoStore.blockedNumbers[index].phone;
        demoStore.blockedNumbers.splice(index, 1);
      }

      await recordAdminActivity({
        actor_email: actorEmail,
        action: "unblocked_number",
        section: "Customers & Fraud Shield",
        detail: `Unblocked ${removedPhone}.`,
      });

      return NextResponse.json({ unblocked: true, phone: removedPhone });
    }

    if (action === "resolve_enquiry") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) {
        return NextResponse.json(
          { error: "Enquiry id is required." },
          { status: 400 }
        );
      }

      const nextStatus: CustomerEnquiry["status"] =
        body.status === "open" ? "open" : "resolved";

      let updated: CustomerEnquiry;

      if (isSupabaseConfigured()) {
        const admin = createSupabaseAdminClient();
        if (!admin) {
          return NextResponse.json(
            { error: "Supabase admin client not configured." },
            { status: 500 }
          );
        }

        const { data, error } = await admin
          .from("customer_enquiries")
          .update({ status: nextStatus })
          .eq("id", id)
          .select("*")
          .maybeSingle();

        if (error) {
          return NextResponse.json({ error: error.message }, { status: 500 });
        }
        if (!data) {
          return NextResponse.json(
            { error: "Enquiry not found." },
            { status: 404 }
          );
        }
        updated = data as CustomerEnquiry;
      } else {
        const demoStore = getDemoStoreMutable();
        const found = demoStore.enquiries.find((e) => e.id === id);
        if (!found) {
          return NextResponse.json(
            { error: "Enquiry not found." },
            { status: 404 }
          );
        }
        found.status = nextStatus;
        updated = found;
      }

      await recordAdminActivity({
        actor_email: actorEmail,
        action: "resolved_enquiry",
        section: "Customer Enquiries",
        detail: `Marked enquiry from ${updated.name} (${updated.phone}) as ${nextStatus}.`,
      });

      return NextResponse.json({ enquiry: updated });
    }

    if (action === "whatsapp_broadcast") {
      const messageText =
        typeof body.message === "string" ? body.message.trim() : "";
      if (!messageText) {
        return NextResponse.json(
          { error: "Broadcast message is required." },
          { status: 400 }
        );
      }

      const audience =
        typeof body.audience === "string" && body.audience.trim()
          ? body.audience.trim()
          : "all";

      const [orders, enquiries, blocked] = await Promise.all([
        getOrders(),
        getCustomerEnquiries(),
        getBlockedNumbers(),
      ]);

      const blockedSet = new Set(
        blocked.map((b) => extractPhoneLast10(b.phone)).filter(Boolean)
      );
      const recipients = new Set<string>();

      const orderCountsByPhone = new Map<string, number>();
      for (const order of orders) {
        const last10 = extractPhoneLast10(order.customer_phone);
        if (!last10 || blockedSet.has(last10)) continue;
        orderCountsByPhone.set(
          last10,
          (orderCountsByPhone.get(last10) ?? 0) + 1
        );
      }

      if (audience === "repeat") {
        for (const [phone, count] of orderCountsByPhone.entries()) {
          if (count > 1) recipients.add(phone);
        }
      } else if (audience === "enquiries") {
        for (const enq of enquiries) {
          const last10 = extractPhoneLast10(enq.phone);
          if (last10 && !blockedSet.has(last10)) recipients.add(last10);
        }
      } else {
        for (const phone of orderCountsByPhone.keys()) {
          recipients.add(phone);
        }
        if (audience === "all") {
          for (const enq of enquiries) {
            const last10 = extractPhoneLast10(enq.phone);
            if (last10 && !blockedSet.has(last10)) recipients.add(last10);
          }
        }
      }

      const recipientCount = recipients.size;
      const previewSnippet =
        messageText.length > 72
          ? `${messageText.slice(0, 72)}...`
          : messageText;

      await recordAdminActivity({
        actor_email: actorEmail,
        action: "whatsapp_broadcast",
        section: "WhatsApp & Alerts",
        detail: `Queued WhatsApp broadcast to ${recipientCount} ${audience} recipient${recipientCount === 1 ? "" : "s"}: "${previewSnippet}"`,
      });

      return NextResponse.json({
        sent: true,
        mode: session.mode,
        audience,
        recipientCount,
        message: messageText,
      });
    }

    return NextResponse.json(
      {
        error:
          "Unsupported action. Expected block_number, unblock_number, resolve_enquiry, or whatsapp_broadcast.",
      },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to process customer action.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
