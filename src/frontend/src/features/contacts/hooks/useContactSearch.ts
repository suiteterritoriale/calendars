import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchAPI } from "@/features/api/fetchApi";
import { useConfig } from "@/features/config/ConfigProvider";
import type { ContactSuggestion } from "../types";

const DEBOUNCE_MS = 300;
// Without Contacts, the server searches the organization from 3 characters.
const MIN_QUERY_LENGTH = 3;

function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Search the people and groups to invite. With Contacts, from the first
 * character. Without, from MIN_QUERY_LENGTH: a shorter query would use the
 * search quota for nothing.
 * `isStale` is true while the results belong to an older query.
 */
export const useContactSearch = (query: string) => {
  const { config } = useConfig();
  const minLength = config.CONTACTS_ENABLED ? 1 : MIN_QUERY_LENGTH;
  const trimmedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(trimmedQuery, DEBOUNCE_MS);

  const { data, isLoading } = useQuery({
    queryKey: ["contacts", "search", debouncedQuery],
    queryFn: async () => {
      const response = await fetchAPI("contacts/", {
        params: { q: debouncedQuery },
      });
      return (await response.json()) as ContactSuggestion[];
    },
    enabled: debouncedQuery.length >= minLength,
  });
  return { data, isLoading, isStale: trimmedQuery !== debouncedQuery };
};
