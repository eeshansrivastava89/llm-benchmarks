import { useState } from "react";
import { profileName } from "../../../src/lib/run-config.ts";
import { api, usePlans } from "@/api";
import { Badge, Btn, ErrorNote, ModalSheet, Panel } from "./shell";
import type { RunLibrary } from "../../../server/run-queue.ts";
import type { Profile } from "../../../server/profiles.ts";

const field = "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-body";
const row = "flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 hover:bg-muted has-checked:bg-primary-soft";
const hint = "text-label text-muted-foreground";
const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(item => item !== id) : [...list, id];

export function profileVersions(profiles: Profile[]) {
  const groups = new Map<string, Profile[]>();
  for (const p of profiles) {
    if (!groups.has(p.id)) groups.set(p.id, []);
    groups.get(p.id)!.unshift({ ...p, name: profileName(p.name, p.version) });
  }
  return [...groups.values()];
}

export function Profiles() {
  const { data, error } = usePlans();
  const [editing, setEditing] = useState<Profile>();
  if (error) return <ErrorNote>{error.message}</ErrorNote>;
  if (!data) return <p>Loading profiles…</p>;
  return <Panel title="Profiles" actions={<Btn onClick={() => setEditing({ id: "", version: 0, name: "", instructions: "", skills: [] })}>New profile</Btn>}>
    <p className="px-4 py-3 text-meta text-muted-foreground">Choose profiles under New run → Advanced → Context engineering. Saving a revision leaves existing plans unchanged.</p>
    {profileVersions(data.profiles).map(([p]) => (
      <div key={p.id} className="flex items-center gap-3 border-t px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">{p.name} · v{p.version}</p>
          <p className={hint}>{p.skills.length ? `${p.skills.length} skills matched by task` : p.instructions ? "Instructions only" : "No additional context"}</p>
        </div>
        <Btn onClick={() => setEditing(p)}>{p.id === "A" ? "View" : "Edit"}</Btn>
      </div>
    ))}
    {editing && <ProfileEditor profile={editing} library={data} close={() => setEditing(undefined)} />}
  </Panel>;
}

function ProfileEditor({ profile, library, close }: {
  profile: Profile; library: RunLibrary; close: () => void;
}) {
  const [draft, setDraft] = useState(profile);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = library.profiles.findLast(p => p.id === profile.id);
  const locked = draft.id === "A";
  async function submit() {
    setBusy(true);
    try {
      const { name, instructions, skills } = draft;
      await api.saveProfile({ name, instructions, skills, ...(draft.id && { id: draft.id, version: draft.version }) });
      close();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <ModalSheet open onClose={close}>
    <div className="flex items-center justify-between border-b p-4">
      <h2 className="font-semibold">{draft.id ? `${profile.name} · v${profile.version}` : "New profile"}</h2>
      {draft.id && <Btn onClick={() => setDraft({ ...draft, id: "", version: 0, name: draft.name + " copy" })}>Duplicate</Btn>}
    </div>
    <div className="space-y-4 overflow-y-auto p-4">
      <label className="block">Name<input className={field + " mt-1"} disabled={locked} maxLength={64}
        value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
      <label className="block">Additional system instructions
        <textarea rows={6} maxLength={16000} disabled={locked} placeholder={locked ? "Baseline has no added instructions." : "Describe how to approach the work."}
          className={field + " mt-1 h-auto py-2 font-mono text-meta"} value={draft.instructions}
          onChange={e => setDraft({ ...draft, instructions: e.target.value })} />
      </label>
      <p className={hint}>Selected providers receive this text and matching skills. Keep secrets and expected answers out.</p>
      <fieldset disabled={locked}>
        <legend className="mb-1 font-medium">Skills</legend>
        {library.skills.map(s => <label key={s.id} className={row + " items-start"}>
          <input className="mt-1 accent-primary" type="checkbox" checked={draft.skills.includes(s.id)}
            onChange={() => setDraft({ ...draft, skills: toggle(draft.skills, s.id) })} />
          <span><span className="flex items-center gap-2">{s.name} <Badge>{s.task === "research" ? "Ridgecrest" : s.task === "animation" ? "Animation" : "All tasks"}</Badge></span>
            <span className={hint}>{s.text}</span></span>
        </label>)}
      </fieldset>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
    <div className="flex items-center justify-end gap-2 border-t p-4">
      <Btn onClick={close}>Close</Btn>
      {!locked && <Btn variant="primary" disabled={busy || !draft.name.trim() || !!draft.id && latest?.version !== draft.version}
        onClick={submit}>{draft.id ? `Save v${draft.version + 1}` : "Save profile"}</Btn>}
    </div>
  </ModalSheet>;
}
