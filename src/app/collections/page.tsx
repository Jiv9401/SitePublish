import { Suspense } from "react";
import type { Metadata } from "next";
import {
  getPublicProducts,
  getPublicSiteSettings,
} from "@/lib/data/public-catalog";
import { SeasonalBanner } from "@/components/storefront/SeasonalBanner";
import { StorefrontHeader } from "@/components/storefront/StorefrontHeader";
import { StorefrontFooter } from "@/components/storefront/StorefrontFooter";
import { CollectionGalleryClient } from "@/components/storefront/CollectionGalleryClient";
import { ThemeSync } from "@/components/storefront/ThemeSync";
import type { Product } from "@/types/database";

export const metadata: Metadata = {
  title: "All Handloom Collections | JIV FASHION",
  description:
    "Explore heirloom Kadhua Banarasi, Temple Kanjeevaram, Hand-Painted Organza, and Bridal Trousseau drapes crafted by master karigars.",
};

const ARCHIVE_DESCRIPTION =
  "Every loom-authenticated saree in the JIV FASHION archive—from 280-hour Varanasi kadhua brocades to korvai Kanjeevarams and featherweight hand-painted organzas.";

function CollectionsLoadingFallback() {
  return (
    <div className="w-full">
      <div className="h-56 w-full bg-[#31121B]" />
      <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 md:px-10 md:py-12">
        <div className="h-10 w-64 max-w-full animate-pulse bg-[#F3EADD]" />
        <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4 lg:gap-5">
          <div className="h-96 animate-pulse bg-[#F3EADD]" />
          <div className="h-96 animate-pulse bg-[#F3EADD]" />
          <div className="h-96 animate-pulse bg-[#F3EADD]" />
          <div className="h-96 animate-pulse bg-[#F3EADD]" />
        </div>
      </div>
    </div>
  );
}

async function CollectionsGalleryContent({
  products,
  searchParams,
}: {
  products: Product[];
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const resolvedSearchParams = await searchParams;
  const rawQuery = Array.isArray(resolvedSearchParams.q)
    ? resolvedSearchParams.q[0]
    : resolvedSearchParams.q;

  const searchQuery = rawQuery?.trim() ?? "";

  return (
    <CollectionGalleryClient
      key={searchQuery}
      title="All Heritage Weaves"
      subtitle="The Complete Archive"
      description={ARCHIVE_DESCRIPTION}
      products={products}
      initialSearchQuery={searchQuery}
    />
  );
}

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [settings, products] = await Promise.all([
    getPublicSiteSettings(),
    getPublicProducts(),
  ]);

  return (
    <div className="flex min-h-screen flex-col bg-[#FCF9F3] text-[#2D2020]">
      <ThemeSync themeId={settings.active_theme_id} />
      <SeasonalBanner announcementText={settings.announcement_text} />
      <StorefrontHeader />
      <main className="flex-1">
        <Suspense fallback={<CollectionsLoadingFallback />}>
          <CollectionsGalleryContent
            products={products}
            searchParams={searchParams}
          />
        </Suspense>
      </main>
      <StorefrontFooter />
    </div>
  );
}
