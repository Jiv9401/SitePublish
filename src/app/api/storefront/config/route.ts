import { NextResponse, connection } from "next/server";
import { getSiteSettings } from "@/lib/data/store";

export async function GET() {
  try {
    await connection();
    const settings = await getSiteSettings();
    const { store_config } = settings;

    return NextResponse.json(
      {
        whatsapp: {
          order_on_whatsapp_enabled:
            store_config.whatsapp.order_on_whatsapp_enabled,
          business_phone: store_config.whatsapp.business_phone,
        },
        payments: store_config.payments,
        header_menu: store_config.header_menu,
        footer_social: store_config.footer_social,
        languages: store_config.languages,
        free_shipping_threshold_inr: settings.free_shipping_threshold_inr,
        fall_pico_fee_inr: settings.fall_pico_fee_inr,
        blouse_stitching_fee_inr: settings.blouse_stitching_fee_inr,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to load storefront configuration.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
