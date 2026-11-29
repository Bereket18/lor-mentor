"use client";

import { useQuery } from "@tanstack/react-query";
import {
  fetchSupportPublicInfo,
  SUPPORT_PUBLIC_FALLBACK,
  SUPPORT_PUBLIC_INFO_KEY,
  type SupportPublicInfo,
} from "@/lib/support-public";

/**
 * The public help-centre configuration for client pages (the signed-in help
 * centre). Falls back to the safe default while loading or on error, so the
 * draft banner is shown by default and no mailbox line appears until the API
 * answers.
 */
export function useSupportPublicInfo(): SupportPublicInfo {
  const query = useQuery({
    queryKey: SUPPORT_PUBLIC_INFO_KEY,
    queryFn: fetchSupportPublicInfo,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  return query.data ?? SUPPORT_PUBLIC_FALLBACK;
}
