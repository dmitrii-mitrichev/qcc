import { useEffect, useRef, useState } from "react";

import { type FolderFacts, folderFacts, folderProbe } from "../../state/folders";
import { store, useApp } from "../../state/store";

/**
 * What is known of each folder, asked once per folder through a thread that reaches it;
 * `undefined` while asking and where no thread does.
 */
export function useFolderFacts(folders: readonly string[]): Record<string, FolderFacts | undefined> {
  const threads = useApp((state) => state.threads);
  const [facts, setFacts] = useState<Record<string, FolderFacts>>({});
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    for (const folder of folders) {
      if (asked.current.has(folder)) continue;
      const probe = folderProbe(folder, Object.values(threads));
      if (!probe) continue;
      asked.current.add(folder);
      store()
        .api.call("thread.stat", { thread_id: probe.thread, paths: [probe.folder, ...probe.gits] })
        .then(
          (result) => mounted.current && setFacts((known) => ({ ...known, [folder]: folderFacts(probe, result.found) })),
          () => asked.current.delete(folder),
        );
    }
  }, [folders, threads]);

  return facts;
}
