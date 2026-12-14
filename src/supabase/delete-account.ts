import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Deletes the signed-in account and everything linked to it.
 *
 * Only the server can delete an auth user, so this calls the delete-account
 * edge function. The function reads the caller's own JWT and deletes that
 * user; the browser never sends a user id and never holds a service key.
 * Every user-owned table references auth.users(id) on delete cascade, so the
 * rows go with the account. RLS is untouched.
 */
export async function deleteAccount(client: SupabaseClient): Promise<void> {
  const { error } = await client.functions.invoke("delete-account", { method: "POST" });
  if (error) throw error;
}
