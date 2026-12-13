import { createSupabaseAdminClient } from "./admin";
import { SAREE_MEDIA_BUCKET } from "./config";

export interface MediaUploadResult {
  url: string;
  path: string;
  storageMode: "supabase" | "demo";
}

export async function uploadSareeMedia(
  file: File,
  folder: "drapes" | "macros" | "videos" = "drapes"
): Promise<MediaUploadResult> {
  const admin = createSupabaseAdminClient();
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const objectPath = `${folder}/${Date.now()}-${safeName}`;

  if (!admin) {
    // Demo fallback when Supabase storage keys are not connected yet
    const buffer = Buffer.from(await file.arrayBuffer());
    const mime = file.type || "image/jpeg";
    return {
      url: `data:${mime};base64,${buffer.toString("base64")}`,
      path: objectPath,
      storageMode: "demo",
    };
  }

  const arrayBuffer = await file.arrayBuffer();
  const { error } = await admin.storage
    .from(SAREE_MEDIA_BUCKET)
    .upload(objectPath, arrayBuffer, {
      contentType: file.type,
      upsert: false,
    });

  if (error) {
    throw new Error(`Storage upload failed: ${error.message}`);
  }

  const {
    data: { publicUrl },
  } = admin.storage.from(SAREE_MEDIA_BUCKET).getPublicUrl(objectPath);

  return {
    url: publicUrl,
    path: objectPath,
    storageMode: "supabase",
  };
}
