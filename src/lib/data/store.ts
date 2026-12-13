import {
  SEED_ACTIVITY_LOGS,
  SEED_ANALYTICS_EVENTS,
  SEED_BLOCKED_NUMBERS,
  SEED_COLLECTIONS,
  SEED_COUPONS,
  SEED_ENQUIRIES,
  SEED_EXPENSES,
  SEED_LEDGER,
  SEED_MANUAL_INVOICES,
  SEED_ORDERS,
  SEED_PRODUCTS,
  SEED_RETURN_REQUESTS,
  SEED_REVIEWS,
  SEED_SITE_SETTINGS,
  SEED_SUBSCRIBERS,
  mergeExchangePolicyDefaults,
  mergeStoreConfigDefaults,
  withSiteSettingsDefaults,
} from "@/data/seed";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type {
  AccountingLedgerEntry,
  AdminActivityLog,
  AnalyticsEvent,
  BlockedNumber,
  BusinessExpense,
  Collection,
  Coupon,
  CustomerEnquiry,
  ManualInvoice,
  NewsletterSubscriber,
  Order,
  Product,
  ReturnExchangeRequest,
  Review,
  SiteSettings,
  StoreConfig,
} from "@/types/database";

// In-memory demo store for interactive previewing before Supabase env vars are added
const demoStore = {
  siteSettings: structuredClone(SEED_SITE_SETTINGS),
  collections: structuredClone(SEED_COLLECTIONS),
  products: structuredClone(SEED_PRODUCTS),
  coupons: structuredClone(SEED_COUPONS),
  reviews: structuredClone(SEED_REVIEWS),
  orders: structuredClone(SEED_ORDERS),
  ledger: structuredClone(SEED_LEDGER),
  expenses: structuredClone(SEED_EXPENSES),
  analytics: structuredClone(SEED_ANALYTICS_EVENTS),
  returnRequests: structuredClone(SEED_RETURN_REQUESTS),
  manualInvoices: structuredClone(SEED_MANUAL_INVOICES),
  enquiries: structuredClone(SEED_ENQUIRIES),
  subscribers: structuredClone(SEED_SUBSCRIBERS),
  blockedNumbers: structuredClone(SEED_BLOCKED_NUMBERS),
  activityLogs: structuredClone(SEED_ACTIVITY_LOGS),
};

function mergePartialStoreConfig(
  current: StoreConfig,
  patch: Partial<StoreConfig>
): StoreConfig {
  return mergeStoreConfigDefaults({
    ...current,
    ...patch,
    footer_social: patch.footer_social
      ? { ...current.footer_social, ...patch.footer_social }
      : current.footer_social,
    seo: patch.seo ? { ...current.seo, ...patch.seo } : current.seo,
    languages: patch.languages
      ? { ...current.languages, ...patch.languages }
      : current.languages,
    marketing: patch.marketing
      ? { ...current.marketing, ...patch.marketing }
      : current.marketing,
    whatsapp: patch.whatsapp
      ? { ...current.whatsapp, ...patch.whatsapp }
      : current.whatsapp,
    payments: patch.payments
      ? { ...current.payments, ...patch.payments }
      : current.payments,
    couriers: patch.couriers
      ? {
          shiprocket: {
            ...current.couriers.shiprocket,
            ...patch.couriers.shiprocket,
          },
          shipmozo: {
            ...current.couriers.shipmozo,
            ...patch.couriers.shipmozo,
          },
          delhivery: {
            ...current.couriers.delhivery,
            ...patch.couriers.delhivery,
          },
          bluedart: {
            ...current.couriers.bluedart,
            ...patch.couriers.bluedart,
          },
        }
      : current.couriers,
  });
}

export async function getSiteSettings(): Promise<SiteSettings> {
  if (!isSupabaseConfigured()) {
    return withSiteSettingsDefaults(demoStore.siteSettings);
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return withSiteSettingsDefaults(demoStore.siteSettings);

  const { data } = await supabase
    .from("site_settings")
    .select("*")
    .eq("id", "global")
    .maybeSingle();

  return withSiteSettingsDefaults(data as Partial<SiteSettings> | null);
}

export async function updateSiteSettings(
  patch: Partial<SiteSettings>
): Promise<SiteSettings> {
  if (!isSupabaseConfigured()) {
    demoStore.siteSettings = {
      ...demoStore.siteSettings,
      ...patch,
      exchange_policy: patch.exchange_policy
        ? mergeExchangePolicyDefaults({
            ...demoStore.siteSettings.exchange_policy,
            ...patch.exchange_policy,
          })
        : demoStore.siteSettings.exchange_policy,
      store_config: patch.store_config
        ? mergePartialStoreConfig(
            mergeStoreConfigDefaults(demoStore.siteSettings.store_config),
            patch.store_config
          )
        : mergeStoreConfigDefaults(demoStore.siteSettings.store_config),
      updated_at: new Date().toISOString(),
    };
    return withSiteSettingsDefaults(demoStore.siteSettings);
  }

  const admin = createSupabaseAdminClient();
  if (!admin) throw new Error("Supabase admin client not configured");

  const nextPatch: Partial<SiteSettings> = { ...patch };
  if (patch.store_config) {
    const current = await getSiteSettings();
    nextPatch.store_config = mergePartialStoreConfig(
      current.store_config,
      patch.store_config
    );
  }

  const { data, error } = await admin
    .from("site_settings")
    .update(nextPatch)
    .eq("id", "global")
    .select("*")
    .single();

  if (error) throw new Error(error.message);
  return withSiteSettingsDefaults(data as Partial<SiteSettings>);
}

export async function getCollections(): Promise<Collection[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.collections].sort(
      (a, b) => a.display_order - b.display_order
    );
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return demoStore.collections;

  const { data } = await supabase
    .from("collections")
    .select("*")
    .order("display_order", { ascending: true });

  return (data as Collection[] | null) ?? [];
}

const PUBLIC_PRODUCT_SELECT =
  "*, variants:product_variants(id, product_id, sku, color_name, color_hex, price_inr, compare_at_price_inr, stock_qty, primary_image, secondary_image, detail_images, preview_video_url, is_default), collection:collections(slug, name)" as const;

const INTERNAL_PRODUCT_SELECT =
  "*, variants:product_variants(*), collection:collections(slug, name)" as const;

type SupabaseServerClient = NonNullable<
  Awaited<ReturnType<typeof createSupabaseServerClient>>
>;

function sanitizeProduct(
  product: Product,
  includeInternal?: boolean
): Product {
  if (includeInternal) return product;
  return {
    ...product,
    variants: product.variants.map((variant) => {
      const publicVariant = { ...variant };
      delete publicVariant.cogs_inr;
      return publicVariant;
    }),
  };
}

function mapSupabaseProductRow(
  row: Record<string, unknown>,
  includeInternal?: boolean
): Product {
  const col = row.collection as { slug?: string; name?: string } | null;
  return sanitizeProduct(
    {
      ...(row as unknown as Product),
      collection_slug: col?.slug,
      collection_name: col?.name,
    },
    includeInternal
  );
}

async function fetchSupabaseProducts(
  supabase: SupabaseServerClient,
  options?: {
    slug?: string;
    includeInactive?: boolean;
    includeInternal?: boolean;
  }
): Promise<Product[]> {
  let rows: Record<string, unknown>[] | null = null;

  if (options?.includeInternal) {
    let query = supabase
      .from("products")
      .select(INTERNAL_PRODUCT_SELECT)
      .order("created_at", { ascending: false });
    if (options.slug) query = query.eq("slug", options.slug);
    if (!options.includeInactive) query = query.eq("is_active", true);
    const { data } = await query;
    rows = data as Record<string, unknown>[] | null;
  } else {
    let query = supabase
      .from("products")
      .select(PUBLIC_PRODUCT_SELECT)
      .order("created_at", { ascending: false });
    if (options?.slug) query = query.eq("slug", options.slug);
    if (!options?.includeInactive) query = query.eq("is_active", true);
    const { data } = await query;
    rows = data as Record<string, unknown>[] | null;
  }

  if (!rows) return [];
  return rows.map((row) => mapSupabaseProductRow(row, options?.includeInternal));
}

export async function getProducts(options?: {
  collectionSlug?: string;
  includeInactive?: boolean;
  includeInternal?: boolean;
}): Promise<Product[]> {
  const getDemoProducts = () =>
    demoStore.products
      .filter((p) => {
        if (!options?.includeInactive && !p.is_active) return false;
        if (
          options?.collectionSlug &&
          p.collection_slug !== options.collectionSlug
        ) {
          return false;
        }
        return true;
      })
      .map((p) => sanitizeProduct(p, options?.includeInternal));

  if (!isSupabaseConfigured()) {
    return getDemoProducts();
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) return getDemoProducts();

  const mapped = await fetchSupabaseProducts(supabase, {
    includeInactive: options?.includeInactive,
    includeInternal: options?.includeInternal,
  });

  if (options?.collectionSlug) {
    return mapped.filter((p) => p.collection_slug === options.collectionSlug);
  }
  return mapped;
}

export async function getProductBySlug(
  slug: string,
  options?: {
    includeInactive?: boolean;
    includeInternal?: boolean;
  }
): Promise<Product | null> {
  const getDemoProduct = () => {
    const found =
      demoStore.products.find(
        (p) => p.slug === slug && (options?.includeInactive || p.is_active)
      ) ?? null;
    return found ? sanitizeProduct(found, options?.includeInternal) : null;
  };

  if (!isSupabaseConfigured()) {
    return getDemoProduct();
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) return getDemoProduct();

  const rows = await fetchSupabaseProducts(supabase, {
    slug,
    includeInactive: options?.includeInactive,
    includeInternal: options?.includeInternal,
  });

  return rows[0] ?? null;
}

export async function getProductReviews(productId: string): Promise<Review[]> {
  if (!isSupabaseConfigured()) {
    return demoStore.reviews.filter((r) => r.product_id === productId);
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from("reviews")
    .select("*")
    .eq("product_id", productId)
    .order("created_at", { ascending: false });
  return (data as Review[] | null) ?? [];
}

export async function getCoupons(): Promise<Coupon[]> {
  if (!isSupabaseConfigured()) {
    return demoStore.coupons;
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return [];
  const { data } = await supabase.from("coupons").select("*");
  return (data as Coupon[] | null) ?? [];
}

export async function getOrders(): Promise<Order[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.orders].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("orders")
    .select("*, items:order_items(*), shipment:shipments(*)")
    .order("created_at", { ascending: false });
  return (data as Order[] | null) ?? [];
}

export async function getOrderByNumber(
  orderNumber: string
): Promise<Order | null> {
  if (!isSupabaseConfigured()) {
    return (
      demoStore.orders.find(
        (o) => o.order_number.toLowerCase() === orderNumber.toLowerCase()
      ) ?? null
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return null;
  const { data } = await admin
    .from("orders")
    .select("*, items:order_items(*), shipment:shipments(*)")
    .ilike("order_number", orderNumber)
    .maybeSingle();
  return (data as Order | null) ?? null;
}

export async function getLedgerEntries(): Promise<AccountingLedgerEntry[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.ledger].sort((a, b) =>
      b.entry_date.localeCompare(a.entry_date)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("accounting_ledger")
    .select("*")
    .order("entry_date", { ascending: false });
  return (data as AccountingLedgerEntry[] | null) ?? [];
}

export async function getExpenses(): Promise<BusinessExpense[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.expenses].sort((a, b) =>
      b.expense_date.localeCompare(a.expense_date)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("business_expenses")
    .select("*")
    .order("expense_date", { ascending: false });
  return (data as BusinessExpense[] | null) ?? [];
}

export async function getAnalyticsEvents(): Promise<AnalyticsEvent[]> {
  if (!isSupabaseConfigured()) {
    return demoStore.analytics;
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("analytics_events")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(500);
  return (data as AnalyticsEvent[] | null) ?? [];
}

export async function getReturnRequests(): Promise<ReturnExchangeRequest[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.returnRequests].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("return_requests")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as ReturnExchangeRequest[] | null) ?? [];
}

export async function getManualInvoices(): Promise<ManualInvoice[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.manualInvoices].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("manual_invoices")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as ManualInvoice[] | null) ?? [];
}

export async function getCustomerEnquiries(): Promise<CustomerEnquiry[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.enquiries].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("customer_enquiries")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as CustomerEnquiry[] | null) ?? [];
}

export async function getNewsletterSubscribers(): Promise<
  NewsletterSubscriber[]
> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.subscribers].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("newsletter_subscribers")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as NewsletterSubscriber[] | null) ?? [];
}

export async function getBlockedNumbers(): Promise<BlockedNumber[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.blockedNumbers].sort((a, b) =>
      b.blocked_at.localeCompare(a.blocked_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("blocked_numbers")
    .select("*")
    .order("blocked_at", { ascending: false });
  return (data as BlockedNumber[] | null) ?? [];
}

export async function getActivityLogs(): Promise<AdminActivityLog[]> {
  if (!isSupabaseConfigured()) {
    return [...demoStore.activityLogs].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return [];
  const { data } = await admin
    .from("admin_activity_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  return (data as AdminActivityLog[] | null) ?? [];
}

export async function recordAdminActivity(input: {
  actor_email: string;
  action: string;
  section: string;
  detail: string;
}): Promise<AdminActivityLog> {
  const entry: AdminActivityLog = {
    id: `act-${crypto.randomUUID()}`,
    actor_email: input.actor_email,
    action: input.action,
    section: input.section,
    detail: input.detail,
    created_at: new Date().toISOString(),
  };

  if (!isSupabaseConfigured()) {
    demoStore.activityLogs.unshift(entry);
    return entry;
  }

  const admin = createSupabaseAdminClient();
  if (!admin) return entry;

  const { data, error } = await admin
    .from("admin_activity_logs")
    .insert({
      actor_email: input.actor_email,
      action: input.action,
      section: input.section,
      detail: input.detail,
    })
    .select("*")
    .single();

  if (error || !data) {
    return entry;
  }

  return data as AdminActivityLog;
}

export function getDemoStoreMutable() {
  return demoStore;
}
