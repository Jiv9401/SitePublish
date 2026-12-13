import { BlueDartAdapter } from "@/lib/shipping/providers/bluedart";
import { DelhiveryAdapter } from "@/lib/shipping/providers/delhivery";
import { ShiprocketAdapter } from "@/lib/shipping/providers/shiprocket";
import type { CourierAdapter, CourierProviderName } from "@/lib/shipping/types";

export * from "@/lib/shipping/types";

const VALID_PROVIDERS: ReadonlySet<CourierProviderName> = new Set([
  "shiprocket",
  "delhivery",
  "bluedart",
]);

export function resolveCourierProviderName(
  provider?: string | null
): CourierProviderName {
  const candidate = (provider ?? process.env.COURIER_PROVIDER ?? "shiprocket")
    .trim()
    .toLowerCase();

  if (VALID_PROVIDERS.has(candidate as CourierProviderName)) {
    return candidate as CourierProviderName;
  }

  return "shiprocket";
}

export function getCourierAdapter(
  provider?: CourierProviderName
): CourierAdapter {
  const resolved = resolveCourierProviderName(provider);

  switch (resolved) {
    case "delhivery":
      return new DelhiveryAdapter();
    case "bluedart":
      return new BlueDartAdapter();
    case "shiprocket":
    default:
      return new ShiprocketAdapter();
  }
}
