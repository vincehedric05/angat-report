import { createClient } from "npm:@supabase/supabase-js@2";

// Sends the waiting staff alerts to Firebase. The database calls this after a report
// arrives or is forwarded. The caller sends nothing that is trusted: who gets which alert
// comes from claim_notifications(), and each alert can be claimed only once. So a stranger
// who calls this address cannot send, change or repeat an alert.
//
// Needs one secret: FCM_SERVICE_ACCOUNT, the full text of the Firebase service account file.

// must match CHANNEL in src/app/services/push.service.ts
const CHANNEL = "reports";

interface Alert {
  report_id: string;
  report_type: string;
  agency: string;
  forwarded: boolean;
  token: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const b64url = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

// signs in to Google with the service account; the result works for one hour
async function accessToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    b64url(JSON.stringify({ alg: "RS256", typ: "JWT" })) +
    "." +
    b64url(
      JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: sa.token_uri,
        iat: now,
        exp: now + 3600,
      }),
    );
  const der = Uint8Array.from(
    atob(sa.private_key.replace(/-----[^-]+-----|\s/g, "")),
    (c) => c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  );
  const res = await fetch(sa.token_uri, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

// No description, location or contact details: this text shows on a locked screen.
function message(a: Alert) {
  const type = a.report_type[0].toUpperCase() + a.report_type.slice(1);
  return {
    message: {
      token: a.token,
      notification: {
        title: a.forwarded ? `Forwarded report: ${type}` : `New report: ${type}`,
        body: a.forwarded ? `Forwarded to ${a.agency}. Tap to open it.` : `For ${a.agency}. Tap to open it.`,
      },
      data: { report_id: a.report_id },
      android: {
        priority: "HIGH",
        ttl: "3600s", // an alert that could not be delivered for an hour is dropped
        notification: { channel_id: CHANNEL, tag: a.report_id, default_sound: true },
      },
    },
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "Server keys missing" }, 500);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // sign in before claiming, so that alerts stay waiting when the secret is wrong
  let sa: any;
  let bearer: string;
  try {
    sa = JSON.parse(Deno.env.get("FCM_SERVICE_ACCOUNT") ?? "");
    bearer = await accessToken(sa);
  } catch (e) {
    console.error("Check the FCM_SERVICE_ACCOUNT secret:", e instanceof Error ? e.message : e);
    return json({ error: "Firebase is not set up" }, 500);
  }

  const { data, error } = await db.rpc("claim_notifications");
  if (error) {
    console.error("Could not read the waiting alerts:", error.message);
    return json({ error: "Could not read the waiting alerts" }, 500);
  }

  const send = (a: Alert) =>
    fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify(message(a)),
    });

  let sent = 0;
  const gone: string[] = [];
  await Promise.all(
    ((data ?? []) as Alert[]).map(async (a) => {
      try {
        let res = await send(a);
        if (res.status >= 500) {
          await res.body?.cancel();
          await new Promise((r) => setTimeout(r, 1000));
          res = await send(a); // Firebase had a short problem: one more try
        }
        const text = await res.text();
        if (res.ok) sent++;
        else if (res.status === 404 && text.includes("UNREGISTERED")) gone.push(a.token);
        else console.error("Alert not sent:", res.status, text);
      } catch (e) {
        console.error("Alert not sent:", e instanceof Error ? e.message : e);
      }
    }),
  );

  // phones that removed the app or logged out
  if (gone.length) await db.from("staff_devices").delete().in("token", gone);

  return json({ ok: true, sent });
});
