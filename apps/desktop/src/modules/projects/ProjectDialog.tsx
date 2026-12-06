import { open } from "@tauri-apps/plugin-dialog";
import { FolderPlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { native } from "../../api/platform";
import type { Project, ProjectIcon } from "../../api/protocol.gen";
import { store } from "../../state/store";
import { useUi } from "../../ui/registry";
import { tailPath } from "../../util/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IconPicker } from "./IconPicker";

export function ProjectDialog(props: {
  close: () => void;
  project?: Project;
  draft?: { name: string; folders: string[] };
  /** The id of a project section to show first instead of "General". */
  section?: string;
}) {
  const { project, close } = props;
  const sections = useUi((snapshot) => snapshot.projectSections);
  const [name, setName] = useState(project?.name ?? props.draft?.name ?? "");
  const [icon, setIcon] = useState<ProjectIcon | null>(project?.icon ?? null);
  const [folders, setFolders] = useState<string[]>(project?.folders ?? props.draft?.folders ?? []);
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const add = (paths: string[]) => {
    setFolders((current) => [...current, ...paths.filter((path) => path && !current.includes(path))]);
  };

  const browse = async () => {
    const picked = await open({ directory: true, multiple: true, title: "Folders of the project" });
    if (Array.isArray(picked)) add(picked);
    else if (typeof picked === "string") add([picked]);
  };

  // A folder typed but not added yet still counts.
  const all = typed.trim() && !folders.includes(typed.trim()) ? [...folders, typed.trim()] : folders;
  const save = async () => {
    setSaving(true);
    const saved = await store().saveProject(project?.id ?? null, name, all, icon);
    setSaving(false);
    if (saved) close();
  };

  const general = (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="project-name">Name</FieldLabel>
          <div className="flex gap-2">
            <IconPicker value={icon} onChange={setIcon} />
            <Input id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Shop" />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="project-folder">Repositories and folders</FieldLabel>
          {folders.length > 0 && (
            <ul className="flex flex-col gap-1">
              {folders.map((folder) => (
                <li key={folder} className="flex items-center gap-2 rounded-md border px-2.5 py-1 font-mono text-xs">
                  <span className="min-w-0 flex-1 truncate" title={folder}>
                    {tailPath(folder, 64)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${folder}`}
                    onClick={() => setFolders(folders.filter((other) => other !== folder))}
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <Input
              id="project-folder"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !typed.trim()) return;
                event.preventDefault();
                add([typed.trim()]);
                setTyped("");
              }}
              placeholder="/path/to/repository"
              spellCheck={false}
            />
            {native && (
              <Button type="button" variant="outline" onClick={() => void browse()}>
                <FolderPlusIcon /> Browse…
              </Button>
            )}
          </div>
        </Field>
        {!project && sections.length > 0 && (
          <FieldDescription>
            {sections.map((section) => section.title).join(", ")} can be set once the project is created.
          </FieldDescription>
        )}
      </FieldGroup>
      <DialogFooter className="sm:justify-between">
        {project ? (
          <Button
            type="button"
            variant={confirmDelete ? "destructive" : "ghost"}
            onClick={() => {
              if (!confirmDelete) return setConfirmDelete(true);
              void store().deleteProject(project.id).then(close);
            }}
            title="Its threads stay, outside any project; no files are touched"
          >
            {confirmDelete ? "Really delete the project" : "Delete project"}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving || !name.trim() || all.length === 0}>
            {saving ? "Saving…" : project ? "Save" : "Create project"}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{project ? project.name || "Project" : "New project"}</DialogTitle>
          <DialogDescription>
            A project groups threads that work in its repositories and folders. Threads started in one of them join it,
            and so do threads already there that are in no project.
          </DialogDescription>
        </DialogHeader>
        {project && sections.length > 0 ? (
          <Tabs defaultValue={sections.some((section) => section.id === props.section) ? props.section : "general"}>
            {/* Scrolls rather than squeezes when more sections than a phone's width can show are added. */}
            <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none]">
              <TabsTrigger value="general">General</TabsTrigger>
              {sections.map((section) => (
                <TabsTrigger key={section.id} value={section.id}>
                  {section.title}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="general">{general}</TabsContent>
            {sections.map((section) => (
              <TabsContent key={section.id} value={section.id} className="flex flex-col gap-4">
                <section.render project={project} />
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={close}>
                    Close
                  </Button>
                </DialogFooter>
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          general
        )}
      </DialogContent>
    </Dialog>
  );
}
