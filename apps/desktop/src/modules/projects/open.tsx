import type { Project } from "../../api/protocol.gen";
import { ui } from "../../ui/registry";
import { ProjectDialog } from "./ProjectDialog";

/** Without `project`, creates one from `draft`; `section` is the id of a project section to show first. */
export function openProject(project?: Project, options: { draft?: { name: string; folders: string[] }; section?: string } = {}) {
  ui.showDialog(({ close }) => <ProjectDialog close={close} project={project} draft={options.draft} section={options.section} />);
}
