import { NextRequest, NextResponse } from "next/server";
import {
  buildAdminDashboardPayload,
  parseAnalyticsWindowDays,
} from "@/lib/admin/analytics";
import {
  getActivityLogs,
  getAnalyticsEvents,
  getBlockedNumbers,
  getCollections,
  getCoupons,
  getCustomerEnquiries,
  getExpenses,
  getLedgerEntries,
  getManualInvoices,
  getNewsletterSubscribers,
  getOrders,
  getProducts,
  getReturnRequests,
  getSiteSettings,
} from "@/lib/data/store";
import { requireStaffSession } from "@/lib/supabase/auth";

export async function GET(request: NextRequest) {
  try {
    const session = await requireStaffSession();

    const { searchParams } = new URL(request.url);
    const analyticsDays = parseAnalyticsWindowDays(searchParams.get("days"));

    const [
      orders,
      ledger,
      expenses,
      analytics,
      products,
      collections,
      coupons,
      settings,
      invoices,
      returnRequests,
      enquiries,
      subscribers,
      blockedNumbers,
      activityLogs,
    ] = await Promise.all([
      getOrders(),
      getLedgerEntries(),
      getExpenses(),
      getAnalyticsEvents(),
      getProducts({ includeInactive: true, includeInternal: true }),
      getCollections(),
      getCoupons(),
      getSiteSettings(),
      getManualInvoices(),
      getReturnRequests(),
      getCustomerEnquiries(),
      getNewsletterSubscribers(),
      getBlockedNumbers(),
      getActivityLogs(),
    ]);

    const payload = buildAdminDashboardPayload({
      orders,
      ledger,
      expenses,
      analytics,
      products,
      collections,
      coupons,
      settings,
      analyticsDays,
      invoices,
      returnRequests,
      enquiries,
      subscribers,
      blockedNumbers,
      activityLogs,
      mode: session.mode,
      user: {
        id: session.userId,
        email: session.email,
        fullName: session.profile?.full_name ?? null,
        role: session.role,
      },
    });

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to load admin dashboard.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
