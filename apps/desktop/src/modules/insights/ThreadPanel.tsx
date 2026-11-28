import type { Project } from "../../api/protocol.gen";
import { threadTitle } from "../../state/selectors";
import { useApp } from "../../state/store";
import { CopyButton, ProjectIconView } from "../../ui/kit";
import type { ThreadContext } from "../../ui/registry";
import { tailPath } from "../../util/format";
import { ThreadMcp, hasThreadMcp } from "../mcp/ThreadMcp";
import { ThreadSkills, useHasThreadSkills } from "../skills/ThreadSkills";
import { Fact, Section } from "./Facts";

/**
 * The thread's settings that the header does not show: where it works, its
 * session, who started it, and its MCP servers and skills with their switches.
 * The agent, model, effort and permissions are in the header, so not here.
 */
export function ThreadPanel({ thread, provider, parent }: ThreadContext) {
  const project = useProject(thread.project ?? null);
  const settings = useApp((state) => state.settings?.settings);
  const skills = useHasThreadSkills();
  return (
    <>
      <Section title="Where">
        <Fact label="Directory" title={thread.cwd}>
          {tailPath(thread.cwd, 32)}
        </Fact>
        {thread.environment && (
          <>
            <Fact label="Environment">
              {thread.environment.id} · {thread.environment.state}
            </Fact>
            <Fact label="Source" title={thread.environment.source_dir}>
              {tailPath(thread.environment.source_dir, 32)}
            </Fact>
          </>
        )}
        {project && (
          <Fact label="Project">
            <span className="inline-flex min-w-0 items-center gap-1">
              {project.icon && <ProjectIconView icon={project.icon} size={12} />}
              {project.name}
            </span>
          </Fact>
        )}
        {thread.provider_session && (
          <Fact label="Session" title={thread.provider_session}>
            <span className="inline-flex items-center gap-1">
              <code className="truncate font-mono text-xs">{thread.provider_session.slice(0, 13)}</code>
              <CopyButton text={thread.provider_session} label="Copy the session id" />
            </span>
          </Fact>
        )}
        {parent && (
          <Fact label="Started by" title={parent.title ?? parent.id}>
            {threadTitle(parent)}
          </Fact>
        )}
      </Section>
      {hasThreadMcp(thread, settings) && (
        <Section title="MCP servers">
          <ThreadMcp thread={thread} provider={provider} />
        </Section>
      )}
      {skills && (
        <Section title="Skills">
          <ThreadSkills thread={thread} />
        </Section>
      )}
    </>
  );
}

function useProject(id: string | null): Project | null {
  return useApp((state) => (id ? (state.projects.find((project) => project.id === id) ?? null) : null));
}
