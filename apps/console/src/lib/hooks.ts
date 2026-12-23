import { useCallback, useEffect, useState } from "react";
import { api, apiPages } from "../api";
import { resolveOrgId } from "../config";
import type { Mission, Org } from "../types";

export function useOrg() {
  const [org, setOrg] = useState<Org | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  function reload() {
    setLoading(true);
    return api<Org>(`/v1/orgs/${resolveOrgId()}`)
      .then((value) => {
        setOrg(value);
        setError(null);
        return value;
      })
      .catch((reason: unknown) => {
        setError(reason);
        throw reason;
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    void reload().catch(() => undefined);
  }, []);

  return { org, error, loading, reload };
}

/** Shared mission list fetch used by hubs that only need the org's missions. */
export function useMissions({ allPages = false, archived = false } = {}) {
  const [missions, setMissions] = useState<Mission[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    try {
      const path = archived ? "/v1/missions?archive=archived" : "/v1/missions";
      const items = allPages
        ? await apiPages<Mission>(path)
        : (await api<{ items: Mission[] }>(path, {}, { silent: true })).items;
      setMissions(items);
      setError(null);
      return items;
    } catch (reason) {
      setError(reason);
      setMissions((current) => current ?? []);
      throw reason;
    }
  }, [allPages, archived]);

  useEffect(() => {
    void reload().catch(() => undefined);
  }, [reload]);

  return { missions, error, loading: missions === null, reload };
}

export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · AIdversary` : "AIdversary";
  }, [title]);
}
