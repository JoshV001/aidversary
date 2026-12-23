import { FormEvent, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { ChoiceGroup } from "../components/ChoiceGroup";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton } from "../components/Feedback";
import { TextArea, TextInput } from "../components/Field";
import { Icon, type IconName } from "../components/Icon";
import { ModelFamilyMark, ProviderMark } from "../components/ProviderMark";
import { resolveOrgId } from "../config";
import {
  LOCKED_PROVIDER_HINT,
  PROVIDERS,
  detectModelFamily,
  modelsForProvider,
  normalizeProviderId,
  profilesCollide,
  providerById,
  type InventoryModel,
  type ProviderId,
  type ProviderInventoryEntry,
} from "../lib/providers";
import { fromDatetimeLocal, localTimeZoneLabel, toDatetimeLocal } from "../lib/datetimeLocal";
import type { Mission, ModelProfiles } from "../types";
import { TIERS } from "../types";

const TIER_META: Record<(typeof TIERS)[number], { label: string; icon: IconName; title: string }> = {
  observe: {
    label: "Observe",
    icon: "radar",
    title: "Observe — recon only (dns.resolve, http.get). No exploit validation or changes.",
  },
  prove: {
    label: "Prove",
    icon: "shield",
    title: "Prove — validate an exploit path (adds http.request). Confirm impact without remediating.",
  },
  remediate: {
    label: "Remediate",
    icon: "wrench",
    title: "Remediate — propose fixes (change.propose) with dual approval before apply.",
  },
};

/** Mission agent profile slots from schema (coordinator/grc are org-level). */
const PROFILE_SLOTS = ["red", "validator", "blue", "fix_eval"] as const;
type ProfileSlot = (typeof PROFILE_SLOTS)[number];

const PROFILE_META: Record<ProfileSlot, { label: string; icon: IconName; blurb: string }> = {
  red: { label: "Red", icon: "target", blurb: "Attacker / recon agent" },
  validator: { label: "Validator", icon: "shield", blurb: "Independent confirmation" },
  blue: { label: "Blue", icon: "bot", blurb: "Defender recommendations" },
  fix_eval: { label: "Fix-eval", icon: "wrench", blurb: "Retest after remediation" },
};

type ProfileDraft = {
  enabled: boolean;
  providerId: string;
  model: string;
  custom: string;
};

type ProviderInventoryState = {
  status: "loading" | "ready" | "error";
  byId: Map<string, ProviderInventoryEntry>;
  detail?: string;
};

function defaultWindow() {
  const start = new Date();
  return { start: start.toISOString(), end: new Date(start.getTime() + 86_400_000).toISOString() };
}

function pickDefaultModel(
  providerId: string,
  preferred: string | undefined,
  orgModels: string[],
  liveModels?: string[] | null,
): string {
  const models = modelsForProvider(providerId, orgModels, liveModels);
  if (preferred && models.includes(preferred)) return preferred;
  const normalized = normalizeProviderId(providerId);
  if (normalized === "ollama" || normalized === "local") return models[0] ?? preferred ?? "";
  if (preferred) return preferred;
  return models[0] ?? "";
}

function initialDrafts(profiles: Mission["modelProfiles"] | undefined): Record<ProfileSlot, ProfileDraft> {
  // Local lab defaults: Ollama only (smollm2*). Hosted names still selectable when keyed.
  const defaults: Record<ProfileSlot, { providerId: string; model: string }> = {
    red: { providerId: "ollama", model: "smollm2:135m" },
    validator: { providerId: "ollama", model: "smollm2-fix:135m" },
    blue: { providerId: "ollama", model: "smollm2:135m" },
    fix_eval: { providerId: "ollama", model: "smollm2-fix:135m" },
  };
  const out = {} as Record<ProfileSlot, ProfileDraft>;
  for (const slot of PROFILE_SLOTS) {
    const existing = profiles?.[slot];
    const fallback = defaults[slot];
    out[slot] = {
      enabled: Boolean(existing) || slot === "red" || slot === "validator",
      providerId: normalizeProviderId(existing?.providerId ?? fallback.providerId),
      model: existing?.model ?? fallback.model,
      custom: "",
    };
    if (!profiles && (slot === "blue" || slot === "fix_eval")) out[slot].enabled = true;
    if (profiles && !existing) out[slot].enabled = false;
  }
  return out;
}

function liveIdsFor(entry: ProviderInventoryEntry | undefined): string[] | null {
  if (!entry) return null;
  return entry.models.map((model) => model.id);
}

function modelMetaMap(entry: ProviderInventoryEntry | undefined): Map<string, InventoryModel> {
  const map = new Map<string, InventoryModel>();
  for (const model of entry?.models ?? []) map.set(model.id, model);
  return map;
}

export function MissionForm({ mission }: { mission?: Mission }) {
  const navigate = useNavigate();
  const window = mission?.scope.timeWindow ?? defaultWindow();
  const profiles = mission?.modelProfiles ?? mission?.scope.modelProfiles;
  const [name, setName] = useState(mission?.name ?? "Lab web");
  const [description, setDescription] = useState(mission?.description ?? "");
  const [tier, setTier] = useState<(typeof TIERS)[number]>((mission?.impactTierMax as (typeof TIERS)[number]) ?? "observe");
  const [asset, setAsset] = useState(mission?.scope.assets?.[0]?.value ?? "juice-shop");
  const [start, setStart] = useState(window.start ?? "");
  const [end, setEnd] = useState(window.end ?? "");
  const [approvers, setApprovers] = useState((mission?.scope.approvers ?? []).join(", "));
  const [drafts, setDrafts] = useState(() => initialDrafts(profiles));
  const [orgProfiles, setOrgProfiles] = useState<ModelProfiles | null>(null);
  const [inventory, setInventory] = useState<ProviderInventoryState>({
    status: "loading",
    byId: new Map(),
  });
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<ModelProfiles>(`/v1/orgs/${resolveOrgId()}/model-profiles`, {}, { silent: true })
      .then((data) => {
        if (!cancelled) setOrgProfiles(data);
      })
      .catch(() => {
        if (!cancelled) setOrgProfiles(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{
      providers: ProviderInventoryEntry[];
      ollama?: { ok: boolean; models: string[]; detail?: string };
      detail?: string;
    }>("/v1/providers/inventory", {}, { silent: true })
      .then((data) => {
        if (cancelled) return;
        const byId = new Map<string, ProviderInventoryEntry>();
        for (const entry of data.providers ?? []) {
          byId.set(normalizeProviderId(entry.id), entry);
        }
        setInventory({ status: "ready", byId });
      })
      .catch(async () => {
        // Fallback: keep Ollama live path if aggregate inventory is unavailable.
        try {
          const ollama = await api<{ ok: boolean; models: string[]; detail?: string }>(
            "/v1/ollama/models",
            {},
            { silent: true },
          );
          if (cancelled) return;
          const byId = new Map<string, ProviderInventoryEntry>();
          byId.set("ollama", {
            id: "ollama",
            available: true,
            models: (ollama.ok ? ollama.models : []).map((id) => ({
              id,
              family: detectModelFamily(id),
              source: "ollama",
            })),
            detail: ollama.detail,
          });
          for (const provider of PROVIDERS) {
            if (provider.id === "ollama") continue;
            if (provider.requiresKey) {
              byId.set(provider.id, {
                id: provider.id,
                available: false,
                lockedReason: LOCKED_PROVIDER_HINT,
                models: [],
              });
            } else {
              byId.set(provider.id, { id: provider.id, available: true, models: [] });
            }
          }
          setInventory({
            status: "ready",
            byId,
            detail: "Provider inventory unavailable; using Ollama /api/tags fallback.",
          });
        } catch {
          if (!cancelled) {
            setInventory({
              status: "error",
              byId: new Map(),
              detail: "Model inventory unavailable.",
            });
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const inventoryKey = useMemo(() => {
    const parts: string[] = [];
    for (const [id, entry] of inventory.byId) {
      parts.push(`${id}:${entry.available ? "1" : "0"}:${entry.models.map((m) => m.id).join(",")}`);
    }
    return parts.join("|");
  }, [inventory.byId]);

  // Snap drafts onto live inventory when tags/local lists arrive; bounce off locked providers.
  useEffect(() => {
    if (inventory.status !== "ready") return;
    const preferredBySlot = initialDrafts(undefined);
    setDrafts((state) => {
      let changed = false;
      const next = { ...state };
      for (const slot of PROFILE_SLOTS) {
        const draft = next[slot];
        let providerId = normalizeProviderId(draft.providerId);
        const entry = inventory.byId.get(providerId);
        if (entry && !entry.available) {
          providerId = "ollama";
          const ollamaEntry = inventory.byId.get("ollama");
          const live = liveIdsFor(ollamaEntry) ?? [];
          const preferred = preferredBySlot[slot].model;
          const model = live.includes(preferred) ? preferred : live[0] ?? "";
          next[slot] = { ...draft, providerId, model, custom: "" };
          changed = true;
          continue;
        }
        if (providerId !== "ollama" && providerId !== "local") continue;
        const live = liveIdsFor(entry);
        if (live == null || live.length === 0) continue;
        if (live.includes(draft.model)) continue;
        const preferred = preferredBySlot[slot].model;
        const model = live.includes(preferred) ? preferred : live[0] ?? "";
        if (model === draft.model) continue;
        next[slot] = { ...draft, model };
        changed = true;
      }
      return changed ? next : state;
    });
  }, [inventory.status, inventoryKey, inventory.byId]);

  const orgModelsByProvider = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!orgProfiles) return map;
    for (const profile of Object.values(orgProfiles)) {
      if (!profile?.providerId || !profile.model) continue;
      const key = normalizeProviderId(profile.providerId);
      const list = map.get(key) ?? [];
      if (!list.includes(profile.model)) list.push(profile.model);
      map.set(key, list);
    }
    return map;
  }, [orgProfiles]);

  const redValCollision =
    drafts.red.enabled &&
    drafts.validator.enabled &&
    profilesCollide(
      { providerId: drafts.red.providerId, model: drafts.red.model },
      { providerId: drafts.validator.providerId, model: drafts.validator.model },
    );
  const blueFixCollision =
    drafts.blue.enabled &&
    drafts.fix_eval.enabled &&
    profilesCollide(
      { providerId: drafts.blue.providerId, model: drafts.blue.model },
      { providerId: drafts.fix_eval.providerId, model: drafts.fix_eval.model },
    );
  const collision = redValCollision || blueFixCollision;

  function patchDraft(slot: ProfileSlot, patch: Partial<ProfileDraft>) {
    setDrafts((state) => ({ ...state, [slot]: { ...state[slot], ...patch } }));
  }

  function toggleSlot(slot: ProfileSlot) {
    setDrafts((state) => ({
      ...state,
      [slot]: { ...state[slot], enabled: !state[slot].enabled },
    }));
  }

  function selectProvider(slot: ProfileSlot, next: ProviderId) {
    const entry = inventory.byId.get(next);
    if (entry && !entry.available) return;
    const orgModels = orgModelsByProvider.get(next) ?? [];
    const live = liveIdsFor(entry);
    const preferred =
      next === "ollama" || next === "local" ? initialDrafts(undefined)[slot].model : undefined;
    const nextModel = pickDefaultModel(next, preferred, orgModels, live);
    patchDraft(slot, { providerId: next, model: nextModel, custom: "" });
  }

  function selectModel(slot: ProfileSlot, next: string) {
    patchDraft(slot, { model: next });
  }

  function applyCustomModel(slot: ProfileSlot) {
    const value = drafts[slot].custom.trim();
    if (!value) return;
    patchDraft(slot, { model: value, custom: "" });
  }

  function counterpart(slot: ProfileSlot): { providerId: string; model: string } | null {
    if (slot === "red" && drafts.validator.enabled) return drafts.validator;
    if (slot === "validator" && drafts.red.enabled) return drafts.red;
    if (slot === "blue" && drafts.fix_eval.enabled) return drafts.fix_eval;
    if (slot === "fix_eval" && drafts.blue.enabled) return drafts.blue;
    return null;
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!drafts.red.enabled && !drafts.validator.enabled && !drafts.blue.enabled && !drafts.fix_eval.enabled) {
      setError(new Error("Enable at least one model profile."));
      return;
    }
    if (redValCollision) {
      setError(new Error("Validator provider+model must differ from red."));
      return;
    }
    if (blueFixCollision) {
      setError(new Error("Fix-eval provider+model must differ from blue."));
      return;
    }
    if (new Date(end).getTime() <= new Date(start).getTime()) {
      setError(new Error("Window end must be after window start."));
      return;
    }
    const modelProfiles: Record<string, { providerId: string; model: string }> = {};
    for (const slot of PROFILE_SLOTS) {
      if (!drafts[slot].enabled) continue;
      modelProfiles[slot] = { providerId: drafts[slot].providerId, model: drafts[slot].model };
    }
    const body = {
      name,
      description: description || undefined,
      impactTierMax: tier,
      assets: [{ kind: "host", value: asset }],
      timeWindow: { start, end },
      approvers: approvers
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      modelProfiles,
    };
    setSaving(true);
    try {
      const saved = mission
        ? await api<Mission>(`/v1/missions/${mission.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<Mission>("/v1/missions", { method: "POST", body: JSON.stringify(body) });
      navigate(`/missions/${saved.id}`);
    } catch (reason) {
      setError(reason);
    } finally {
      setSaving(false);
    }
  }

  function providerHint(entry: ProviderInventoryEntry | undefined, providerId: string): string {
    if (entry && !entry.available) return entry.lockedReason ?? LOCKED_PROVIDER_HINT;
    if (providerId === "ollama") {
      if (inventory.status === "loading") return "Loading installed Ollama tags…";
      if (!entry) return "Ollama inventory unavailable.";
      if (entry.models.length === 0) return entry.detail ?? "Ollama has no installed tags.";
      return entry.detail ?? `Installed tags (${entry.models.length})`;
    }
    if (providerId === "local") {
      if (inventory.status === "loading") return "Scanning local model dirs…";
      if (!entry) return "Local inventory unavailable.";
      if (entry.models.length === 0) return entry.detail ?? "No local GGUF/HF models found.";
      return entry.detail ?? `Local models (${entry.models.length})`;
    }
    return entry?.detail ?? `Models for ${providerById(providerId as ProviderId)?.label ?? providerId}`;
  }

  function profileCard(slot: ProfileSlot) {
    const draft = drafts[slot];
    const meta = PROFILE_META[slot];
    const providerId = draft.providerId;
    const model = draft.model;
    const normalized = normalizeProviderId(providerId);
    const orgModels = orgModelsByProvider.get(normalized) ?? [];
    const entry = inventory.byId.get(normalized);
    const live =
      inventory.status === "loading"
        ? null
        : liveIdsFor(entry) ?? (entry ? [] : null);
    const models = modelsForProvider(providerId, orgModels, live);
    const modelOptions =
      normalized === "ollama" || normalized === "local"
        ? models
        : model && !models.includes(model)
          ? [...models, model]
          : models;
    const metaById = modelMetaMap(entry);
    const known = Boolean(providerById(normalized as ProviderId));
    const other = counterpart(slot);
    const modelHint = providerHint(entry, normalized);

    return (
      <div
        key={slot}
        className={`profile-card profile-${slot}${draft.enabled ? " is-enabled" : " is-disabled"}`}
      >
        <button
          type="button"
          className="profile-card-toggle"
          aria-pressed={draft.enabled}
          onClick={() => toggleSlot(slot)}
        >
          <span className="profile-card-icon" aria-hidden="true">
            <Icon name={meta.icon} size={18} />
          </span>
          <span className="profile-card-copy">
            <strong>{meta.label}</strong>
            <span className="hint">{meta.blurb}</span>
          </span>
          <span className={`profile-card-check${draft.enabled ? " is-on" : ""}`} aria-hidden="true">
            <Icon name="check" size={16} />
          </span>
        </button>

        <div
          className={`profile-card-body${draft.enabled ? " is-open" : ""}`}
          aria-hidden={!draft.enabled}
          {...(draft.enabled ? {} : { inert: "" })}
        >
          <div className="profile-card-clip">
            <div
              className="profile-card-settings"
              aria-disabled={!draft.enabled}
              data-collapsed={draft.enabled ? undefined : "true"}
            >
              <p className="hint mono profile-card-summary">
                {providerId}/{model || "…"}
              </p>
              <ChoiceGroup
                label={`${meta.label} provider`}
                variant="tiles"
                value={(known ? normalizeProviderId(providerId) : "ollama")}
                onChange={(next) => selectProvider(slot, next)}
                options={PROVIDERS.map((provider) => {
                  const providerEntry = inventory.byId.get(provider.id);
                  const locked =
                    inventory.status === "ready" && providerEntry ? !providerEntry.available : Boolean(provider.requiresKey);
                  const title = locked
                    ? providerEntry?.lockedReason ?? LOCKED_PROVIDER_HINT
                    : provider.hint;
                  return {
                    value: provider.id,
                    disabled: locked,
                    title,
                    label: (
                      <>
                        <ProviderMark providerId={provider.id} size={15} />
                        <span>{provider.short}</span>
                      </>
                    ),
                  };
                })}
              />
              <div key={`${slot}-${providerId}`} className="model-reveal" aria-live="polite">
                {(normalized === "ollama" || normalized === "local") && modelOptions.length === 0 ? (
                  <p className={`hint${entry && entry.models.length === 0 && normalized === "ollama" ? " warn-hint" : ""}`}>
                    {modelHint}
                  </p>
                ) : (
                  <ChoiceGroup
                    label={`${meta.label} model`}
                    variant="tiles"
                    className="model-chips"
                    value={model}
                    onChange={(next) => selectModel(slot, next)}
                    hint={modelHint}
                    options={modelOptions.map((item) => {
                      const family = metaById.get(item)?.family ?? detectModelFamily(item);
                      return {
                        value: item,
                        disabled: Boolean(other && other.providerId === providerId && other.model === item),
                        title:
                          other && other.providerId === providerId && other.model === item
                            ? "Must differ from the paired profile"
                            : item,
                        label: (
                          <>
                            <ModelFamilyMark family={family} size={13} />
                            <span>{metaById.get(item)?.label ?? item}</span>
                          </>
                        ),
                      };
                    })}
                  />
                )}
                <div className="custom-model-row">
                  <TextInput
                    label={`Custom ${meta.label.toLowerCase()} model`}
                    value={draft.custom}
                    placeholder="or type a model id"
                    onChange={(event) => patchDraft(slot, { custom: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        applyCustomModel(slot);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => applyCustomModel(slot)}
                    disabled={!draft.custom.trim()}
                  >
                    Use
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="stack form-panel mission-form">
      <TextInput label="Name" value={name} onChange={(event) => setName(event.target.value)} required />
      <TextArea label="Description" value={description} onChange={(event) => setDescription(event.target.value)} rows={3} />

      <ChoiceGroup
        label="Impact cap"
        value={tier}
        onChange={setTier}
        className="impact-tiers"
        options={TIERS.map((item) => ({
          value: item,
          title: TIER_META[item].title,
          label: (
            <>
              <Icon name={TIER_META[item].icon} size={15} />
              <span>{TIER_META[item].label}</span>
            </>
          ),
        }))}
        hint="Observe → Prove → Remediate. Cap limits tools the red agent may use."
      />

      <TextInput
        label="Lab asset host"
        value={asset}
        onChange={(event) => setAsset(event.target.value)}
        required
        placeholder="juice-shop"
      />

      <div className="split">
        <TextInput
          label="Window start"
          type="datetime-local"
          value={toDatetimeLocal(start)}
          onChange={(event) => setStart(fromDatetimeLocal(event.target.value))}
          required
        />
        <TextInput
          label="Window end"
          type="datetime-local"
          value={toDatetimeLocal(end)}
          onChange={(event) => setEnd(fromDatetimeLocal(event.target.value))}
          required
        />
      </div>
      <p className="hint">Times use {localTimeZoneLabel()}.</p>
      <TextInput
        label="Approver ids"
        value={approvers}
        onChange={(event) => setApprovers(event.target.value)}
        placeholder="User ids, comma-separated"
      />

      <fieldset className="profile-fieldset">
        <legend>Model profiles (mission)</legend>
        <div className="profile-card-grid">{PROFILE_SLOTS.map(profileCard)}</div>
        <p className={`hint${collision ? " warn-hint" : ""}`}>
          {redValCollision
            ? "Red and validator must use different provider+model pairs."
            : blueFixCollision
              ? "Blue and fix-eval must use different provider+model pairs."
              : inventory.detail
                ? inventory.detail
                : "Validator ≠ red; fix-eval ≠ blue when both are enabled. Hosted providers need API keys."}
        </p>
      </fieldset>

      <ErrorBanner error={error} />
      <AsyncButton type="submit" className="primary" icon={mission ? "check" : "plus"} busy={saving} disabled={collision}>
        {mission ? "Save draft" : "Create draft"}
      </AsyncButton>
    </form>
  );
}
