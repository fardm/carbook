import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Account profile — the display name lives in public.profiles (one row per
 * user, RLS: own row only). The email stays in auth.users and is read-only.
 *
 * Both helpers take the shared client so the view never builds its own; the
 * table is only reachable for the signed-in user thanks to RLS.
 */

/** The stored display name, or "" when the user has not set one yet. */
export async function loadDisplayName(
  client: SupabaseClient,
  userId: string,
): Promise<string> {
  const { data, error } = await client
    .from("profiles")
    .select("display_name")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  const name = (data as { display_name?: unknown } | null)?.display_name;
  return typeof name === "string" ? name : "";
}

/** Saves the trimmed name and returns the value that was stored. */
export async function saveDisplayName(
  client: SupabaseClient,
  userId: string,
  displayName: string,
): Promise<string> {
  const name = displayName.trim();
  const { error } = await client
    .from("profiles")
    .upsert({ id: userId, display_name: name }, { onConflict: "id" });
  if (error) throw error;
  return name;
}
