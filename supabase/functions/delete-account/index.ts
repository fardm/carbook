// Supabase Edge Function: delete the CALLING user's account.
//
// The browser can never delete an auth user with the publishable key, and it
// must never hold the service-role key. This function runs on the server:
//   1. read the caller's JWT from the Authorization header;
//   2. resolve that JWT to a user (anon client + the caller's token);
//   3. delete THAT user with the admin client — never an id from the body,
//      so the caller can only ever delete themselves;
//   4. every user-owned table references auth.users(id) on delete cascade,
//      so all rows go with the account.
//
// RLS stays exactly as it is: the service role is used only inside this
// function, only for this one delete.
//
// Deploy:
//   supabase functions deploy delete-account
// Required secrets (Supabase sets these automatically):
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) {
    return json({ error: "not_configured" }, 500);
  }

  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) {
    return json({ error: "missing_token" }, 401);
  }

  // The caller's own client: used ONLY to ask Supabase who this token is.
  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const {
    data: { user },
    error: userError,
  } = await caller.auth.getUser();
  if (userError || !user) {
    return json({ error: "not_authenticated" }, 401);
  }

  // Admin client, server-side only: deletes the account resolved above.
  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) {
    return json({ error: "delete_failed" }, 500);
  }

  return json({ deleted: true }, 200);
});
