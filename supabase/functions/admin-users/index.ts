import { createClient } from "npm:@supabase/supabase-js@2";

const AGENCIES = ["MDRRMO", "Fire", "Police", "Health"];
const ROLES = ["admin", "responder"];
const PHONE_RE = /^[+0-9][0-9 +()\-]{6,19}$/;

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

const clean = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max) || null;

// checks the profile fields sent by the page
function readProfile(b: any):
  | { error: string }
  | { value: { role: string; agency: string | null; display_name: string; position: string | null; phone: string | null } } {
  const role = String(b.role ?? "");
  if (!ROLES.includes(role)) return { error: "Choose a role" };

  const agency = role === "responder" ? String(b.agency ?? "") : "";
  if (role === "responder" && !AGENCIES.includes(agency)) {
    return { error: "Choose a department for a responder" };
  }

  const display_name = clean(b.display_name, 80);
  if (!display_name) return { error: "Enter the full name" };

  const phone = clean(b.phone, 20);
  if (phone && !PHONE_RE.test(phone)) return { error: "Enter a valid phone number" };

  return {
    value: { role, agency: agency || null, display_name, position: clean(b.position, 60), phone },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "Server keys missing" }, 500);
  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // ---- who is calling? ----
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Not logged in" }, 401);
  const { data: caller, error: callerErr } = await db.auth.getUser(token);
  if (callerErr || !caller.user) return json({ error: "Not logged in" }, 401);
  const me = caller.user.id;

  const { data: mine } = await db.from("profiles").select("role").eq("id", me).maybeSingle();
  if (mine?.role !== "admin") return json({ error: "Admins only" }, 403);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  // ---- list everyone ----
  if (body.action === "list") {
    const { data: list, error } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
    if (error) return json({ error: error.message }, 500);

    const { data: profs } = await db
      .from("profiles")
      .select("id, role, agency, display_name, position, phone");
    const byId = new Map((profs ?? []).map((p: any) => [p.id, p]));

    const users = list.users.map((u: any) => {
      const p: any = byId.get(u.id);
      return {
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at ?? null,
        banned_until: u.banned_until ?? null,
        role: p?.role ?? null,
        agency: p?.agency ?? null,
        display_name: p?.display_name ?? null,
        position: p?.position ?? null,
        phone: p?.phone ?? null,
      };
    });
    return json({ users });
  }

  // ---- create an account ----
  if (body.action === "create") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    if (password.length < 8) return json({ error: "The password needs at least 8 characters" }, 400);

    const p = readProfile(body);
    if ("error" in p) return json(p, 400);

    const { data: created, error: cErr } = await db.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (cErr || !created.user) {
      return json({ error: cErr?.message ?? "Could not create the account" }, 400);
    }

    const { error: pErr } = await db.from("profiles").upsert({ id: created.user.id, ...p.value });
    if (pErr) {
      await db.auth.admin.deleteUser(created.user.id); // undo, so no half-made account is left
      return json({ error: "Could not save the profile: " + pErr.message }, 500);
    }
    return json({ ok: true, id: created.user.id });
  }

  // ---- change role, department, and details ----
  if (body.action === "update") {
    const id = String(body.id ?? "");
    if (!id) return json({ error: "Missing account" }, 400);

    const p = readProfile(body);
    if ("error" in p) return json(p, 400);
    if (id === me && p.value.role !== "admin") {
      return json({ error: "You cannot remove your own administrator role" }, 400);
    }

    const { error } = await db.from("profiles").upsert({ id, ...p.value });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // ---- new password ----
  if (body.action === "set_password") {
    const id = String(body.id ?? "");
    const password = String(body.password ?? "");
    if (!id) return json({ error: "Missing account" }, 400);
    if (password.length < 8) return json({ error: "The password needs at least 8 characters" }, 400);

    const { error } = await db.auth.admin.updateUserById(id, { password });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // ---- disable or enable ----
  if (body.action === "set_active") {
    const id = String(body.id ?? "");
    if (!id) return json({ error: "Missing account" }, 400);
    if (id === me) return json({ error: "You cannot disable your own account" }, 400);

    const { error } = await db.auth.admin.updateUserById(id, {
      ban_duration: body.active ? "none" : "876000h",
    });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  return json({ error: "Unknown action" }, 400);
});
