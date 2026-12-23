import type { LabTarget, ObserveDestination } from "@aidversary/lab-catalog";
import type { VectorPack } from "@aidversary/vector";

export type PackObserveJob = {
  packId: string | null;
  destinations: ObserveDestination[];
  fixtureId: string | null;
};

export type PackObservePlan = {
  jobs: PackObserveJob[];
  skipped: Array<{ packId: string; reason: string }>;
};

function destinationHost(destination: ObserveDestination): string {
  if (destination.host?.trim()) return destination.host.trim();
  const value = destination.value.trim();
  if (destination.kind === "url" || /^https?:\/\//i.test(value) || /^ldap:\/\//i.test(value)) {
    try {
      return new URL(value).hostname;
    } catch {
      return value;
    }
  }
  return value;
}

function targetMatchesHost(target: LabTarget, host: string): boolean {
  const needle = host.trim().toLowerCase();
  return (
    target.host.toLowerCase() === needle ||
    target.id.toLowerCase() === needle ||
    target.aliases.some((alias) => alias.toLowerCase() === needle)
  );
}

function findCatalogTarget(targets: LabTarget[], labTargetId: string | null): LabTarget | undefined {
  if (!labTargetId) return undefined;
  return targets.find((target) => targetMatchesHost(target, labTargetId));
}

function destinationForPack(destinations: ObserveDestination[], target: LabTarget): ObserveDestination | undefined {
  return destinations.find((destination) => targetMatchesHost(target, destinationHost(destination)));
}

/**
 * Bound packs become observe jobs when their lab target is inside compiled destinations.
 * Unbound packs never add a vector. Out-of-scope packs are skipped rather than expanding policy.
 */
export function resolveBoundPackJobs(
  destinations: ObserveDestination[],
  boundPacks: readonly VectorPack[],
  targets: LabTarget[],
): PackObservePlan {
  if (boundPacks.length === 0) {
    return {
      jobs: destinations[0] ? [{ packId: null, destinations, fixtureId: null }] : [],
      skipped: [],
    };
  }
  const jobs: PackObserveJob[] = [];
  const skipped: Array<{ packId: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const pack of boundPacks) {
    const target = findCatalogTarget(targets, pack.labTargetId);
    if (!target) {
      skipped.push({ packId: pack.id, reason: "lab_target_missing" });
      continue;
    }
    const destination = destinationForPack(destinations, target);
    if (!destination) {
      skipped.push({ packId: pack.id, reason: "out_of_scope" });
      continue;
    }
    const key = `${pack.id}:${destinationHost(destination)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push({
      packId: pack.id,
      destinations: [destination, ...destinations.filter((entry) => entry !== destination)],
      fixtureId: pack.detectionMarker ?? target.fixtureId ?? pack.id,
    });
  }
  if (jobs.length === 0 && destinations[0]) {
    return {
      jobs: [{ packId: null, destinations, fixtureId: null }],
      skipped,
    };
  }
  return { jobs, skipped };
}
