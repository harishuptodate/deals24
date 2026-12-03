import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createAlertToggleQueue } from './alertToggleQueue';
import {
  createDealAlert,
  deleteDealAlert,
  getDealAlerts,
  updateDealAlert,
  type CreateDealAlertInput,
  type DealAlert,
} from '@/services/api/alertsApi';
import { useAuth } from '@/contexts/AuthContext';
import { getUserSessionToken } from '@/services/userSession';
import { isLocalAlertPreview } from '@/services/localAlertPreview';

function alertCacheKey(ownerKey: string) {
  return `deals24-alerts:${ownerKey}`;
}

function readCachedAlerts(ownerKey: string): DealAlert[] | null {
  try {
    const raw = localStorage.getItem(alertCacheKey(ownerKey));
    if (raw === null) return null;
    const stored = JSON.parse(raw);
    return Array.isArray(stored) ? stored : null;
  } catch {
    return null;
  }
}

function saveCachedAlerts(ownerKey: string, alerts: DealAlert[]) {
  try {
    localStorage.setItem(alertCacheKey(ownerKey), JSON.stringify(alerts));
  } catch {
    // A full or unavailable cache must not turn a successful save into a failure.
  }
}

export function useDealAlerts() {
  const { user } = useAuth();
  const ownerKey = isLocalAlertPreview ? 'local-preview' : user?.id ? `account:${user.id}` : getUserSessionToken() ? 'account:pending' : 'browser';
  const initialAlerts = readCachedAlerts(ownerKey);
  const [alerts, setAlerts] = useState<DealAlert[]>(initialAlerts ?? []);
  const [isLoading, setIsLoading] = useState(initialAlerts === null);
  const scope = useMemo(() => ({
    ownerKey,
    mounted: false,
    revision: 0,
    changed: new Map<string, number>(),
    refreshId: 0,
    removing: new Set<string>(),
    toggles: null as ReturnType<typeof createAlertToggleQueue> | null,
  }), [ownerKey]);
  const activeScope = useRef(scope);
  activeScope.current = scope;

  const commitAlerts = useCallback((id: string, update: (current: DealAlert[]) => DealAlert[]) => {
    if (activeScope.current !== scope || !scope.mounted) return;
    scope.revision += 1;
    scope.changed.set(id, scope.revision);
    setAlerts((current) => {
      if (activeScope.current !== scope || !scope.mounted) return current;
      const updated = update(current);
      saveCachedAlerts(ownerKey, updated);
      return updated;
    });
  }, [ownerKey, scope]);

  const refresh = useCallback(async (showLoading = true) => {
    const revision = scope.revision;
    const refreshId = ++scope.refreshId;
    if (showLoading) setIsLoading(true);
    try {
      const freshAlerts = await getDealAlerts();
      if (activeScope.current !== scope || !scope.mounted || refreshId !== scope.refreshId) return;
      setAlerts((current) => {
        if (activeScope.current !== scope || !scope.mounted || refreshId !== scope.refreshId) return current;
        const changedSinceRefresh = (id: string) => (scope.changed.get(id) ?? 0) > revision;
        const currentById = new Map(current.map((alert) => [alert._id, alert]));
        const freshIds = new Set(freshAlerts.map((alert) => alert._id));
        // Merge untouched rows while preserving local changes, including removals.
        const merged = [
          ...current.filter((alert) => changedSinceRefresh(alert._id) && !freshIds.has(alert._id)),
          ...freshAlerts.flatMap((alert) => {
            if (changedSinceRefresh(alert._id)) return currentById.get(alert._id) ?? [];
            return { ...alert, active: scope.toggles?.desired(alert._id) ?? alert.active };
          }),
        ];
        saveCachedAlerts(ownerKey, merged);
        return merged;
      });
    } finally {
      if (activeScope.current === scope && scope.mounted && refreshId === scope.refreshId) setIsLoading(false);
    }
  }, [ownerKey, scope]);

  useEffect(() => {
    scope.mounted = true;
    scope.toggles = createAlertToggleQueue((id, active) => updateDealAlert(id, { active }), (id, active) => {
      commitAlerts(id, (current) => current.map((item) => item._id === id ? { ...item, active } : item));
    });
    const cachedAlerts = readCachedAlerts(ownerKey);
    setAlerts(cachedAlerts ?? []);
    refresh(cachedAlerts === null).catch((error) => console.error('Failed to load deal alerts:', error));
    return () => {
      scope.mounted = false;
      scope.toggles.dispose();
    };
  }, [ownerKey, refresh, scope, commitAlerts]);

  const create = async (input: CreateDealAlertInput) => {
    const alert = await createDealAlert(input);
    if (activeScope.current === scope && scope.mounted) await refresh(false);
    return alert;
  };

  const setActive = (alert: DealAlert, active: boolean): Promise<boolean> => {
    if (activeScope.current !== scope || scope.removing.has(alert._id)) return Promise.resolve(false);
    return scope.toggles?.set(alert._id, alert.active, active) ?? Promise.resolve(false);
  };

  const remove = async (alert: DealAlert) => {
    if (scope.removing.has(alert._id)) return;
    scope.removing.add(alert._id);
    try {
      await scope.toggles?.wait(alert._id);
      if (activeScope.current !== scope || !scope.mounted) return;
      await deleteDealAlert(alert._id);
      commitAlerts(alert._id, (current) => current.filter((item) => item._id !== alert._id));
    } finally {
      scope.removing.delete(alert._id);
    }
  };

  const setTargetPrice = async (alert: DealAlert, targetPrice: number | null) => {
    const updated = await updateDealAlert(alert._id, { targetPrice });
    commitAlerts(alert._id, (current) => current.map((item) => item._id === updated._id
      ? { ...item, targetPrice: updated.targetPrice }
      : item));
  };

  const setKeywords = async (alert: DealAlert, keywords: string[]) => {
    const updated = await updateDealAlert(alert._id, { keywords });
    commitAlerts(alert._id, (current) => current.map((item) => item._id === updated._id
      ? { ...item, keywords: updated.keywords }
      : item));
  };

  return { alerts, isLoading, create, setActive, setTargetPrice, setKeywords, remove };
}
