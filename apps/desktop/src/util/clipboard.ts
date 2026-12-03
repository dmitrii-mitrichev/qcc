// The webview's own clipboard API works in Tauri's windows, so no clipboard plugin is
// needed; a refusal is reported rather than thrown.

/** Whether the clipboard took it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
