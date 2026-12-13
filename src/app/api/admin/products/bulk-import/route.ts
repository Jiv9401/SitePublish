import { randomUUID } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import {
  getCollections,
  getDemoStoreMutable,
  recordAdminActivity,
} from "@/lib/data/store";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireStaffSession } from "@/lib/supabase/auth";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { Product, ProductVariant } from "@/types/database";

const CSV_HEADERS = [
  "Title",
  "Subtitle",
  "Slug",
  "CollectionSlug",
  "Fabric",
  "WeaveOrigin",
  "ZariGrade",
  "HSN",
  "GSTRate",
  "SKU",
  "ColorName",
  "ColorHex",
  "PriceINR",
  "CompareAtINR",
  "COGSINR",
  "StockQty",
  "PrimaryImageURL",
  "SecondaryImageURL",
] as const;

const SAMPLE_ROWS = [
  [
    "Kashi Gold Tissue Banarasi",
    "Handwoven Pure Katan Silk & Real Zari",
    "kashi-gold-tissue-banarasi",
    "banarasi",
    "Pure Katan Silk Tissue",
    "Varanasi, India",
    "2G Tested Heritage Zari",
    "5007",
    "5",
    "JIV-BNR-101-SLV",
    "Antique Champagne",
    "#C8A97E",
    "48500",
    "54000",
    "26500",
    "6",
    "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85",
    "https://images.unsplash.com/photo-1583391733956-3750e0ff4e8b?auto=format&fit=crop&w=1100&q=85",
  ],
  [
    "Kashi Gold Tissue Banarasi",
    "Handwoven Pure Katan Silk & Real Zari",
    "kashi-gold-tissue-banarasi",
    "banarasi",
    "Pure Katan Silk Tissue",
    "Varanasi, India",
    "2G Tested Heritage Zari",
    "5007",
    "5",
    "JIV-BNR-101-MRN",
    "Sindoor Maroon",
    "#5E1924",
    "48500",
    "54000",
    "26500",
    "4",
    "https://images.unsplash.com/photo-1617627143750-d86bc21e42bb?auto=format&fit=crop&w=1100&q=85",
    "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85",
  ],
];

const FALLBACK_SAREE_IMAGE =
  "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1100&q=85";

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getRowField(
  row: Record<string, string | number>,
  targetKey: string
): string {
  if (row[targetKey] !== undefined && row[targetKey] !== null) {
    return String(row[targetKey]).trim();
  }
  const lower = targetKey.toLowerCase();
  for (const [key, val] of Object.entries(row)) {
    if (key.trim().toLowerCase() === lower && val !== undefined && val !== null) {
      return String(val).trim();
    }
  }
  return "";
}

function buildImageLookup(
  imageZipUrls?: Record<string, string>
): Map<string, string> {
  const lookup = new Map<string, string>();
  if (!imageZipUrls || typeof imageZipUrls !== "object") return lookup;

  for (const [rawKey, url] of Object.entries(imageZipUrls)) {
    if (typeof url !== "string" || !url.trim()) continue;
    const keyLower = rawKey.trim().toLowerCase();
    lookup.set(keyLower, url.trim());
    const baseName = keyLower.split(/[\\/]/).pop();
    if (baseName) {
      lookup.set(baseName, url.trim());
      const withoutExt = baseName.replace(/\.[^.]+$/, "");
      if (withoutExt) lookup.set(withoutExt, url.trim());
    }
  }
  return lookup;
}

function resolveImageUrl(
  rawUrl: string,
  sku: string,
  imageLookup: Map<string, string>,
  fallback: string
): string {
  if (rawUrl) {
    if (/^(https?:\/\/|\/|data:)/i.test(rawUrl)) {
      return rawUrl;
    }
    const lower = rawUrl.toLowerCase();
    const baseName = lower.split(/[\\/]/).pop() ?? lower;
    const mapped = imageLookup.get(lower) ?? imageLookup.get(baseName);
    if (mapped) return mapped;
  }

  if (sku) {
    const skuLower = sku.toLowerCase();
    const matched =
      imageLookup.get(skuLower) ??
      imageLookup.get(`${skuLower}.jpg`) ??
      imageLookup.get(`${skuLower}.jpeg`) ??
      imageLookup.get(`${skuLower}.png`) ??
      imageLookup.get(`${skuLower}.webp`);
    if (matched) return matched;
  }

  return fallback;
}

function parsePositiveInt(raw: string, fallback = 0): number {
  if (!raw) return fallback;
  const cleaned = raw.replace(/[₹,\s]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

export async function GET() {
  try {
    await requireStaffSession();

    const csvLines = [
      CSV_HEADERS.join(","),
      ...SAMPLE_ROWS.map((row) => row.map(csvCell).join(",")),
    ];
    const csvContent = csvLines.join("\r\n");

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="jiv-sarees-bulk-import-template.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to generate CSV template.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

interface ParsedGroup {
  slug: string;
  title: string;
  subtitle: string;
  collectionId: string;
  collectionSlug?: string;
  collectionName?: string;
  fabric: string;
  weaveOrigin: string;
  zariGrade: string;
  hsnCode: string;
  gstRatePercent: number;
  basePriceInr: number;
  compareAtPriceInr: number | null;
  variants: Array<Omit<ProductVariant, "id" | "product_id">>;
  rowCount: number;
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireStaffSession();

    let body: {
      rows?: unknown;
      imageZipUrls?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      return NextResponse.json(
        { error: "rows array is required and must not be empty." },
        { status: 400 }
      );
    }

    const imageZipUrls =
      body.imageZipUrls &&
      typeof body.imageZipUrls === "object" &&
      !Array.isArray(body.imageZipUrls)
        ? (body.imageZipUrls as Record<string, string>)
        : undefined;
    const imageLookup = buildImageLookup(imageZipUrls);

    const collections = await getCollections();
    const fallbackCollection = collections[0];
    if (!fallbackCollection) {
      return NextResponse.json(
        { error: "No collections exist to attach imported products." },
        { status: 400 }
      );
    }

    const errors: Array<{ row: number; message: string }> = [];
    const groups = new Map<string, ParsedGroup>();

    body.rows.forEach((rawRow, idx) => {
      const rowNum = idx + 1;
      if (!rawRow || typeof rawRow !== "object" || Array.isArray(rawRow)) {
        errors.push({ row: rowNum, message: "Invalid row object." });
        return;
      }

      const row = rawRow as Record<string, string | number>;
      const title = getRowField(row, "Title");
      if (!title) {
        errors.push({ row: rowNum, message: "Title is required." });
        return;
      }

      const priceInr = parsePositiveInt(getRowField(row, "PriceINR"), 0);
      if (priceInr <= 0) {
        errors.push({
          row: rowNum,
          message: "PriceINR must be a positive number.",
        });
        return;
      }

      const rawSlug = getRowField(row, "Slug");
      const slug = slugify(rawSlug || title) || `saree-${Date.now()}-${rowNum}`;

      const colSlugRaw = getRowField(row, "CollectionSlug").toLowerCase();
      const matchedCol =
        collections.find(
          (c) =>
            c.slug.toLowerCase() === colSlugRaw ||
            c.name.toLowerCase() === colSlugRaw
        ) ?? fallbackCollection;

      const compareRaw = parsePositiveInt(getRowField(row, "CompareAtINR"), 0);
      const compareAtPriceInr = compareRaw > priceInr ? compareRaw : null;
      const cogsInr = parsePositiveInt(getRowField(row, "COGSINR"), 0);
      const stockQty = parsePositiveInt(getRowField(row, "StockQty"), 5);
      const gstRate = parsePositiveInt(getRowField(row, "GSTRate"), 5);

      const skuRaw = getRowField(row, "SKU").toUpperCase();
      const sku =
        skuRaw ||
        `JIV-${slug.slice(0, 4).toUpperCase()}-${Date.now().toString(36).toUpperCase().slice(-4)}-${rowNum}`;

      const primaryImage = resolveImageUrl(
        getRowField(row, "PrimaryImageURL"),
        sku,
        imageLookup,
        FALLBACK_SAREE_IMAGE
      );
      const secondaryImage = resolveImageUrl(
        getRowField(row, "SecondaryImageURL"),
        `${sku}-2`,
        imageLookup,
        primaryImage
      );

      const variant: Omit<ProductVariant, "id" | "product_id"> = {
        sku,
        color_name: getRowField(row, "ColorName") || "Signature Shade",
        color_hex: getRowField(row, "ColorHex") || "#461D28",
        price_inr: priceInr,
        compare_at_price_inr: compareAtPriceInr,
        cogs_inr: cogsInr,
        stock_qty: stockQty,
        primary_image: primaryImage,
        secondary_image: secondaryImage,
        detail_images: [],
        preview_video_url: null,
        is_default: false,
      };

      const existingGroup = groups.get(slug);
      if (existingGroup) {
        existingGroup.variants.push(variant);
        existingGroup.rowCount += 1;
      } else {
        variant.is_default = true;
        groups.set(slug, {
          slug,
          title,
          subtitle: getRowField(row, "Subtitle"),
          collectionId: matchedCol.id,
          collectionSlug: matchedCol.slug,
          collectionName: matchedCol.name,
          fabric: getRowField(row, "Fabric") || "Pure Handloom Silk",
          weaveOrigin: getRowField(row, "WeaveOrigin") || "Varanasi, India",
          zariGrade: getRowField(row, "ZariGrade") || "Tested Heritage Zari",
          hsnCode: getRowField(row, "HSN") || "5007",
          gstRatePercent: gstRate,
          basePriceInr: priceInr,
          compareAtPriceInr,
          variants: [variant],
          rowCount: 1,
        });
      }
    });

    if (groups.size === 0) {
      return NextResponse.json({ importedCount: 0, errors }, { status: 400 });
    }

    let importedCount = 0;
    const nowIso = new Date().toISOString();

    if (isSupabaseConfigured()) {
      const admin = createSupabaseAdminClient();
      if (!admin) {
        return NextResponse.json(
          { error: "Supabase admin client not configured." },
          { status: 500 }
        );
      }

      for (const group of groups.values()) {
        const { data: existingSlug } = await admin
          .from("products")
          .select("id")
          .eq("slug", group.slug)
          .maybeSingle();

        const finalSlug = existingSlug
          ? `${group.slug}-${Date.now().toString(36).slice(-4)}`
          : group.slug;

        const { data: insertedProduct, error: prodErr } = await admin
          .from("products")
          .insert({
            slug: finalSlug,
            title: group.title,
            subtitle: group.subtitle,
            description: group.subtitle
              ? `${group.title} — ${group.subtitle}. Handcrafted in ${group.weaveOrigin}.`
              : `${group.title} handcrafted in ${group.weaveOrigin}.`,
            collection_id: group.collectionId,
            fabric: group.fabric,
            weave_origin: group.weaveOrigin,
            zari_grade: group.zariGrade,
            length_meters: 5.5,
            blouse_included: true,
            blouse_length_meters: 0.9,
            care_instructions:
              "Dry Clean Only. Store wrapped in breathable muslin.",
            hsn_code: group.hsnCode,
            gst_rate_percent: group.gstRatePercent,
            base_price_inr: group.basePriceInr,
            compare_at_price_inr: group.compareAtPriceInr,
            is_featured: false,
            is_bridal_couture: group.collectionSlug === "bridal",
            is_active: true,
            rating_avg: 5.0,
            review_count: 0,
            fabric_stories: [],
          })
          .select("id")
          .single();

        if (prodErr || !insertedProduct) {
          errors.push({
            row: 0,
            message: `Failed to import "${group.title}": ${prodErr?.message ?? "unknown error"}`,
          });
          continue;
        }

        const { error: varErr } = await admin.from("product_variants").insert(
          group.variants.map((v) => ({
            ...v,
            product_id: insertedProduct.id,
          }))
        );

        if (varErr) {
          await admin.from("products").delete().eq("id", insertedProduct.id);
          errors.push({
            row: 0,
            message: `Failed to import variants for "${group.title}": ${varErr.message}`,
          });
          continue;
        }

        importedCount += group.rowCount;
      }
    } else {
      const demoStore = getDemoStoreMutable();
      const existingSkus = new Set(
        demoStore.products.flatMap((p) => p.variants.map((v) => v.sku))
      );

      for (const group of groups.values()) {
        const slugTaken = demoStore.products.some((p) => p.slug === group.slug);
        const finalSlug = slugTaken
          ? `${group.slug}-${Date.now().toString(36).slice(-4)}`
          : group.slug;
        const productId = `prod-${randomUUID().slice(0, 8)}`;

        const newProduct: Product = {
          id: productId,
          slug: finalSlug,
          title: group.title,
          subtitle: group.subtitle,
          description: group.subtitle
            ? `${group.title} — ${group.subtitle}. Handcrafted in ${group.weaveOrigin}.`
            : `${group.title} handcrafted in ${group.weaveOrigin}.`,
          collection_id: group.collectionId,
          collection_slug: group.collectionSlug,
          collection_name: group.collectionName,
          fabric: group.fabric,
          weave_origin: group.weaveOrigin,
          zari_grade: group.zariGrade,
          length_meters: 5.5,
          blouse_included: true,
          blouse_length_meters: 0.9,
          care_instructions:
            "Dry Clean Only. Store wrapped in breathable muslin.",
          hsn_code: group.hsnCode,
          gst_rate_percent: group.gstRatePercent,
          base_price_inr: group.basePriceInr,
          compare_at_price_inr: group.compareAtPriceInr,
          is_featured: false,
          is_bridal_couture: group.collectionSlug === "bridal",
          is_active: true,
          rating_avg: 5.0,
          review_count: 0,
          fabric_stories: [],
          variants: group.variants.map((v, vIdx) => {
            let finalSku = v.sku;
            if (existingSkus.has(finalSku)) {
              finalSku = `${finalSku}-${randomUUID().slice(0, 3).toUpperCase()}`;
            }
            existingSkus.add(finalSku);
            return {
              ...v,
              sku: finalSku,
              id: `var-${randomUUID().slice(0, 8)}-${vIdx}`,
              product_id: productId,
            };
          }),
          created_at: nowIso,
          updated_at: nowIso,
        };

        demoStore.products.unshift(newProduct);
        importedCount += group.rowCount;
      }
    }

    await recordAdminActivity({
      actor_email: session.email ?? "admin@jivfashion.in",
      action: "bulk_imported_products",
      section: "Catalog & Inventory",
      detail: `Bulk imported ${importedCount} SKU row${importedCount === 1 ? "" : "s"} (${errors.length} error${errors.length === 1 ? "" : "s"}).`,
    });

    revalidateTag("products", "max");
    revalidatePath("/");
    revalidatePath("/collections");
    revalidatePath("/collections/[slug]", "page");

    return NextResponse.json({ importedCount, errors });
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to bulk import products.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
