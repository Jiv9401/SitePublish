import type { Metadata } from "next";
import { Playfair_Display, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { SmoothScrollProvider } from "@/components/motion/SmoothScrollProvider";
import { ThemeEngineProvider } from "@/themes/ThemeEngineProvider";
import { StoreProvider } from "@/components/storefront/StoreProvider";
import { CartDrawer } from "@/components/storefront/CartDrawer";
import { GlobalQuickViewModal } from "@/components/storefront/GlobalQuickViewModal";

const playfair = Playfair_Display({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  style: ["normal", "italic"],
  variable: "--font-playfair",
  display: "swap",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  title: "JIV FASHION — Luxury Handloom & Heritage Indian Sarees",
  description:
    "Modern Indian heritage luxury sarees crafted in Varanasi, Kanchipuram, and Paithan. Curated heirloom Banarasi, Kanjeevaram, Organza, and Bridal Couture.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${playfair.variable} ${jakarta.variable} h-full`}
    >
      <body className="min-h-full flex flex-col bg-[var(--background)] text-[var(--foreground)] font-sans">
        <SmoothScrollProvider>
          <ThemeEngineProvider initialThemeId="default">
            <StoreProvider>
              {children}
              <CartDrawer />
              <GlobalQuickViewModal />
            </StoreProvider>
          </ThemeEngineProvider>
        </SmoothScrollProvider>
      </body>
    </html>
  );
}
