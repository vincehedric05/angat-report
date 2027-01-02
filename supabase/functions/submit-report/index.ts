import { createClient } from "npm:@supabase/supabase-js@2";

// true = error responses include details (for testing); set to false when it works
const DEBUG = false;

const TYPES = ["fire", "accident", "flood", "landslide", "medical", "crime", "other"];

// which agency receives each type of report first (confirm this with the municipality)
const ROUTING: Record<string, string> = {
  fire: "Fire",
  accident: "Police",
  medical: "Health",
  crime: "Police",
  flood: "MDRRMO",
  landslide: "MDRRMO",
  other: "MDRRMO",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let r: any;
  try {
    r = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  // ---- validate ----
  const lat = Number(r.lat);
  const lng = Number(r.lng);
  if (!TYPES.includes(r.type)) return json({ error: "Invalid type" }, 400);
  if (!(lat >= 14.85 && lat <= 15.05 && lng >= 120.95 && lng <= 121.15)) {
    return json({ error: "Location is outside Angat" }, 400);
  }

  const description = String(r.description ?? "").trim().slice(0, 200);
  const deviceId = String(r.device_id ?? "").slice(0, 64) || null;
  // The app's id is only the time, so two phones can send the same one. The phone's own
  // id is added, so one resident's report is never mistaken for a retry of another's.
  const reportId = String(r.id ?? "").slice(0, 64);
  const clientId = deviceId && reportId ? `${deviceId}:${reportId}` : null;

  // contact details are kept only when the resident turned sharing on
  const contact = (v: unknown, max: number) =>
    r.share_contact === true ? String(v ?? "").trim().slice(0, max) || null : null;
  const source = r.source === "manual" ? "manual" : "gps";
  const accuracy = Number.isFinite(Number(r.accuracy)) ? Math.round(Number(r.accuracy)) : null;

  // the phone's clock can be wrong; ignore times more than 7 days from now
  const t = Number(r.time);
  const reportedAt =
    Number.isFinite(t) && Math.abs(Date.now() - t) < 7 * 86_400_000
      ? new Date(t).toISOString()
      : new Date().toISOString();

  // optional photo (JPEG data URL from the app's camera)
  let photoBytes: Uint8Array | null = null;
  if (typeof r.photo === "string" && r.photo.startsWith("data:image/jpeg;base64,")) {
    if (r.photo.length > 2_800_000) return json({ error: "Photo too large" }, 413);
    try {
      photoBytes = Uint8Array.from(atob(r.photo.split(",")[1]), (c) => c.charCodeAt(0));
    } catch {
      photoBytes = null;
    }
  }

  // ---- database connection (keys are provided by Supabase) ----
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    console.error("Missing server keys", { url: !!url, key: !!key });
    return json(
      DEBUG ? { error: "Server keys missing", url: !!url, key: !!key } : { error: "Server error" },
      500,
    );
  }
  const db = createClient(url, key);

  // ---- simple spam limit: 20 reports per hour per phone ----
  if (deviceId) {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const { count } = await db
      .from("reports")
      .select("id", { count: "exact", head: true })
      .eq("device_id", deviceId)
      .gte("created_at", since);
    if ((count ?? 0) >= 20) return json({ error: "Too many reports. Try again later." }, 429);
  }

  // ---- save ----
  const { data: saved, error } = await db
    .from("reports")
    .insert({
      client_id: clientId,
      type: r.type,
      description: description || null,
      lat,
      lng,
      accuracy_m: accuracy,
      location_source: source,
      channel: "online",
      device_id: deviceId,
      reporter_name: contact(r.reporter_name, 80),
      reporter_phone: contact(r.reporter_phone, 20),
      reporter_barangay: contact(r.reporter_barangay, 40),
      reported_at: reportedAt,
      assigned_agency: ROUTING[r.type] ?? "MDRRMO",
    })
    .select("id, photo_path")
    .single();

  let row = saved;
  let duplicate = false;
  if (error?.code === "23505" && clientId) {
    // retry of a report we already have; its photo may still be missing
    duplicate = true;
    const found = await db
      .from("reports")
      .select("id, photo_path")
      .eq("client_id", clientId)
      .single();
    row = found.data;
  }

  if (!row) {
    console.error("Insert failed", error);
    return json(
      DEBUG
        ? { error: "Could not save report", detail: error?.message, code: error?.code }
        : { error: "Could not save report" },
      500,
    );
  }

  // ---- photo goes to the private bucket ----
  let photoSaved = !!row.photo_path;
  if (photoBytes && !photoSaved) {
    const path = `${row.id}.jpg`;
    const up = await db.storage
      .from("report-photos")
      .upload(path, photoBytes, { contentType: "image/jpeg", upsert: true });
    if (up.error) {
      console.error("Photo upload failed", up.error);
    } else {
      const link = await db.from("reports").update({ photo_path: path }).eq("id", row.id);
      if (link.error) console.error("Photo link failed", link.error);
      else photoSaved = true;
    }
  }

  // photo_saved is false when a photo was sent but could not be kept
  return json({
    ok: true,
    id: row.id,
    ...(duplicate ? { duplicate: true } : {}),
    ...(r.photo ? { photo_saved: photoSaved } : {}),
  });
});
