import { NextRequest, NextResponse } from "next/server";
import { requireStaffSession } from "@/lib/supabase/auth";
import { uploadSareeMedia } from "@/lib/supabase/storage";

const ALLOWED_FOLDERS = new Set(["drapes", "macros", "videos"]);

export async function POST(request: NextRequest) {
  try {
    await requireStaffSession();

    const formData = await request.formData();
    const fileEntry = formData.get("file");
    const folderRaw = formData.get("folder");

    if (!(fileEntry instanceof File) || fileEntry.size === 0) {
      return NextResponse.json(
        { error: "A non-empty media file is required." },
        { status: 400 }
      );
    }

    const folderCandidate =
      typeof folderRaw === "string" ? folderRaw.trim().toLowerCase() : "drapes";
    const folder = (
      ALLOWED_FOLDERS.has(folderCandidate) ? folderCandidate : "drapes"
    ) as "drapes" | "macros" | "videos";

    const result = await uploadSareeMedia(fileEntry, folder);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED_STAFF_ACCESS") {
      return NextResponse.json(
        { error: "Unauthorized staff access." },
        { status: 401 }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to upload media file.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
