import { FormEvent, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api";
import { resolveOrgId } from "../config";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { Shell } from "../components/Shell";
import { useOrg, usePageTitle } from "../lib/hooks";
import { orgSectionFromPath } from "../lib/navActive";
import { canKill, formatRole, isAdmin, isLead } from "../lib/roles";
import type { ModelProfiles, ProviderKeyMeta } from "../types";
import { PROFILE_NAMES, ROLES } from "../types";

export function OrgPage() {
  const location = useLocation();
  const section = orgSectionFromPath(location.pathname, location.hash);
  usePageTitle(section === "members" ? "Members & roles" : section === "profiles" ? "Model profiles" : section === "keys" ? "Provider keys" : "Organization");
  const { org, error, reload } = useOrg();
  const [profiles, setProfiles] = useState<ModelProfiles>({});
  const [keys, setKeys] = useState<ProviderKeyMeta[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<unknown>(null);
  const [usageNote, setUsageNote] = useState<string | null>(null);
  const [probeNote, setProbeNote] = useState<string | null>(null);
  const admin = isAdmin(org);
  const writer = admin || isLead(org);
  const killer = canKill(org);
  const [busy, setBusy] = useState<string | null>(null);

  async function loadKeys() {
    if (!writer) return;
    const page = await api<{ items: ProviderKeyMeta[] }>(`/v1/orgs/${resolveOrgId()}/provider-keys`);
    setKeys(page.items);
  }

  function track(name: string, handler: (event: FormEvent<HTMLFormElement>) => Promise<void>) {
    return (event: FormEvent<HTMLFormElement>) => {
      setBusy(name);
      void handler(event).finally(() => setBusy(null));
    };
  }

  useEffect(() => {
    api<ModelProfiles>(`/v1/orgs/${resolveOrgId()}/model-profiles`)
      .then(setProfiles)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!writer) return;
    void loadKeys().catch(() => undefined);
  }, [writer]);

  useEffect(() => {
    if (!section) return;
    const node = document.getElementById(section);
    if (node) node.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [org, section]);

  async function onMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    setFormError(null);
    try {
      await api(`/v1/orgs/${resolveOrgId()}/members`, {
        method: "POST",
        body: JSON.stringify({ userId: form.get("userId"), displayName: form.get("displayName") || undefined }),
      });
      setNotice("Member saved.");
      element.reset();
      await reload();
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function onRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setFormError(null);
    const missionId = String(form.get("missionId") ?? "").trim();
    try {
      await api(`/v1/orgs/${resolveOrgId()}/roles`, {
        method: "PUT",
        body: JSON.stringify({
          userId: form.get("userId"),
          role: form.get("role"),
          ...(missionId ? { missionId } : {}),
        }),
      });
      setNotice("Role saved.");
      await reload();
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function onProfiles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: Record<string, { providerId: string; model: string }> = {};
    for (const name of PROFILE_NAMES) {
      const providerId = String(form.get(`${name}.provider`) ?? "").trim();
      const model = String(form.get(`${name}.model`) ?? "").trim();
      if (providerId && model) next[name] = { providerId, model };
    }
    setFormError(null);
    try {
      const saved = await api<ModelProfiles>(`/v1/orgs/${resolveOrgId()}/model-profiles`, {
        method: "PUT",
        body: JSON.stringify(next),
      });
      setProfiles(saved);
      setNotice("Model profiles saved.");
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function onProbe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setFormError(null);
    setProbeNote(null);
    try {
      const result = await api<{ ok: boolean; mode: string; text?: string; detail?: string; providerId: string; model: string }>(
        "/v1/providers/probe",
        {
          method: "POST",
          body: JSON.stringify({
            providerId: data.get("providerId"),
            model: data.get("model"),
            prompt: data.get("prompt") || undefined,
          }),
        },
      );
      setProbeNote(
        result.ok
          ? `${result.providerId}/${result.model} live: ${result.text ?? ""}`
          : `${result.providerId}/${result.model} ${result.mode}${result.detail ? ` — ${result.detail}` : result.text ? ` — ${result.text}` : ""}`,
      );
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function onKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setFormError(null);
    try {
      const saved = await api<{ id: string; name: string }>(`/v1/orgs/${resolveOrgId()}/provider-keys`, {
        method: "POST",
        body: JSON.stringify({
          providerId: data.get("providerId"),
          name: data.get("name"),
          secret: data.get("secret"),
        }),
      });
      form.reset();
      setNotice(`Stored ${saved.name} (${saved.id}). The secret is not shown again.`);
      await loadKeys();
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function onDeleteKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const keyId = String(form.get("keyId") ?? "").trim();
    setFormError(null);
    try {
      await api(`/v1/orgs/${resolveOrgId()}/provider-keys/${keyId}`, { method: "DELETE" });
      setNotice(`Deleted provider key ${keyId}.`);
      element.reset();
      await loadKeys();
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function deleteListedKey(keyId: string) {
    setFormError(null);
    setBusy(`delete-${keyId}`);
    try {
      await api(`/v1/orgs/${resolveOrgId()}/provider-keys/${keyId}`, { method: "DELETE" });
      setNotice(`Deleted provider key ${keyId}.`);
      await loadKeys();
    } catch (reason) {
      setFormError(reason);
    } finally {
      setBusy(null);
    }
  }

  async function loadUsage() {
    setFormError(null);
    try {
      const page = await api<{ items: unknown[]; nextCursor: string | null }>(`/v1/orgs/${resolveOrgId()}/usage`);
      setUsageNote(`Usage page returned ${page.items.length} rows.`);
    } catch (reason) {
      setFormError(reason);
    }
  }

  async function globalKill() {
    setFormError(null);
    try {
      await api(`/v1/orgs/${resolveOrgId()}/kill`, { method: "POST", body: "{}" });
      setNotice("Global kill requested for running/paused missions.");
    } catch (reason) {
      setFormError(reason);
    }
  }

  return (
    <Shell tone="brand">
      <section className="mission-hero compact-hero">
        <p className="eyebrow">Directory</p>
        <h1 className="display-brand">
          AIdversary
          <span>{org?.name ?? "Organization"}</span>
        </h1>
        <p className="lede">Members, roles, model profiles, and write-only provider keys for this lab org.</p>
      </section>

      <ErrorBanner error={error ?? formError} />
      {notice && <p className="notice">{notice}</p>}

      {killer && (
        <section className="panel-block" id="kill">
          <header>
            <h2>
              <Icon name="power" />
              Global kill
            </h2>
            <p>Applies the per-mission kill effect to every running or paused mission.</p>
          </header>
          <AsyncButton className="danger" icon="power" onAction={globalKill}>
            Kill all active missions
          </AsyncButton>
        </section>
      )}

      <section className="panel-block" id="members">
          <header>
            <h2>
              <Icon name="users" />
              Members
            </h2>
            <p>{admin ? "Platform admin directory." : "Member and role changes require a platform admin."}</p>
          </header>
          {!admin && (
            <EmptyState icon="users" title="Directory is admin-only">
              Signed in as {org?.caller.userId ?? "this user"}
              {org?.caller.roles?.length
                ? ` · ${org.caller.roles.map((assignment) => formatRole(assignment.role)).join(", ")}`
                : ""}
              . Ask a platform admin to add members or change roles.
            </EmptyState>
          )}
          {admin && (
          <DataList>
            {org?.members?.map((member) => (
              <DataRow
                key={member.userId}
                title={member.displayName ?? member.userId}
                aside={<code className="muted">{member.userId}</code>}
              />
            ))}
          </DataList>
          )}
          {admin && (
          <>
          <form onSubmit={track("member", onMember)} className="stack form-panel">
            <label>
              User id
              <input name="userId" required />
            </label>
            <label>
              Display name
              <input name="displayName" />
            </label>
            <AsyncButton type="submit" className="primary" icon="users" busy={busy === "member"}>
              Add member
            </AsyncButton>
          </form>

          <header className="subhead">
            <h2>
              <Icon name="shield" />
              Roles
            </h2>
            <p>Org-wide or mission-scoped. Red and blue cannot share a mission.</p>
          </header>
          <DataList>
            {org?.roleAssignments?.map((role) => (
              <DataRow
                key={`${role.userId}-${role.role}-${role.missionId}`}
                title={formatRole(role.role)}
                meta={
                  <>
                    <code>{role.userId}</code>
                    {role.missionId ? ` · mission ${role.missionId}` : " · org-wide"}
                  </>
                }
              />
            ))}
          </DataList>
          <form onSubmit={track("role", onRole)} className="stack form-panel">
            <label>
              User id
              <input name="userId" required />
            </label>
            <label>
              Role
              <select name="role">
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {formatRole(role)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mission id
              <input name="missionId" placeholder="Required for mission-scoped roles" />
            </label>
            <AsyncButton type="submit" className="primary" icon="shield" busy={busy === "role"}>
              Assign role
            </AsyncButton>
          </form>
          </>
          )}
        </section>

      <section className="panel-block" id="profiles">
        <header>
          <h2>
              <Icon name="cpu" />
              Model profiles
            </h2>
          <p>Org defaults including the GRC assist profile. Passing controls do not depend on the model.</p>
        </header>
        <form onSubmit={track("profiles", onProfiles)} className="stack form-panel">
          {PROFILE_NAMES.map((name) => (
            <fieldset key={name}>
              <legend>{name}</legend>
              <div className="split">
                <label>
                  Provider
                  <input
                    name={`${name}.provider`}
                    placeholder="provider"
                    defaultValue={profiles[name]?.providerId ?? ""}
                    disabled={!writer}
                  />
                </label>
                <label>
                  Model
                  <input
                    name={`${name}.model`}
                    placeholder="model"
                    defaultValue={profiles[name]?.model ?? ""}
                    disabled={!writer}
                  />
                </label>
              </div>
            </fieldset>
          ))}
          {writer && (
            <AsyncButton type="submit" className="primary" icon="cpu" busy={busy === "profiles"}>
              Save profiles
            </AsyncButton>
          )}
        </form>
      </section>

      {writer && (
        <section className="panel-block" id="keys">
          <header>
            <h2>
              <Icon name="key" />
              Provider keys
            </h2>
            <p>Metadata list only. Secrets are never returned after write.</p>
          </header>
          {keys.length === 0 ? (
            <EmptyState icon="key" title="No provider keys stored">
              Store a BYO key below. The secret is write-only.
            </EmptyState>
          ) : (
            <DataList>
              {keys.map((key) => (
                <DataRow
                  key={key.id}
                  title={
                    <>
                      {key.name} · <code>{key.providerId}</code>
                    </>
                  }
                  meta={
                    <>
                      <code>{key.id}</code> · {new Date(key.createdAt).toLocaleString()}
                    </>
                  }
                  aside={
                    <AsyncButton
                      className="danger"
                      icon="trash"
                      busy={busy === `delete-${key.id}`}
                      onAction={() => deleteListedKey(key.id)}
                    >
                      Delete
                    </AsyncButton>
                  }
                />
              ))}
            </DataList>
          )}
          <form onSubmit={track("key", onKey)} className="stack form-panel">
            <label>
              Provider
              <input name="providerId" required />
            </label>
            <label>
              Name
              <input name="name" required />
            </label>
            <label>
              Secret
              <input name="secret" type="password" autoComplete="off" required />
            </label>
            <AsyncButton type="submit" className="primary" icon="lock" busy={busy === "key"}>
              Store key
            </AsyncButton>
          </form>
          <form onSubmit={track("deleteKey", onDeleteKey)} className="stack form-panel">
            <label>
              Key id to delete
              <input name="keyId" required />
            </label>
            <AsyncButton type="submit" className="danger" icon="trash" busy={busy === "deleteKey"}>
              Delete by id
            </AsyncButton>
          </form>
          <form onSubmit={track("probe", onProbe)} className="stack form-panel">
            <p>Send a short completion through the model gateway. Secrets stay write-only.</p>
            <label>
              Provider
              <input name="providerId" required placeholder="openai, anthropic, google, claude-code…" />
            </label>
            <label>
              Model
              <input name="model" required placeholder="model id" />
            </label>
            <label>
              Prompt
              <input name="prompt" placeholder="Reply with the single word ok." />
            </label>
            <AsyncButton type="submit" className="primary" icon="play" busy={busy === "probe"}>
              Test provider
            </AsyncButton>
            {probeNote && <p className="muted">{probeNote}</p>}
          </form>
        </section>
      )}

      {(admin || isLead(org)) && (
        <section className="panel-block">
          <header>
            <h2>
              <Icon name="chart" />
              Usage
            </h2>
            <p>Gateway metering page. Empty until model traffic is recorded.</p>
          </header>
          <AsyncButton icon="refresh" onAction={loadUsage}>
            Refresh usage
          </AsyncButton>
          {usageNote && <p className="muted">{usageNote}</p>}
        </section>
      )}
    </Shell>
  );
}
