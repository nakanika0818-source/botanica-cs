/**
 * Supabase の public.faqs からFAQを読み取る。サーバー専用。
 * faqs は service_role にだけ select が許されている（RLS と権限は変更しない）。
 * 読み取りだけを行い、書き込みはしない。
 */
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { FaqUnavailableError, toFaqEntries, type FaqEntry } from "./faq";

/** faq_number 順のFAQ。取得に失敗したときや0件のときは FaqUnavailableError を投げる */
export async function fetchFaqs(client?: SupabaseClient): Promise<FaqEntry[]> {
  let db: SupabaseClient;
  try {
    db = client ?? createAdminClient();
  } catch (e) {
    throw new FaqUnavailableError("FAQの取得先の設定がありません", { cause: e });
  }

  let result;
  try {
    result = await db
      .from("faqs")
      .select("faq_number, category, question, answer")
      .order("faq_number", { ascending: true });
  } catch (e) {
    throw new FaqUnavailableError("FAQを取得できませんでした", { cause: e });
  }
  if (result.error) {
    throw new FaqUnavailableError("FAQを取得できませんでした", { cause: result.error });
  }
  return toFaqEntries(result.data);
}
