import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function sanitizeAppleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

export async function focusMacApplication(appName: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  try {
    await execFileAsync("/usr/bin/open", ["-a", appName], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function openUrlOnMac(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;
  if (process.platform !== "darwin") return false;
  try {
    await execFileAsync("/usr/bin/open", [url], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function sendMacNotification(title: string, message: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const safeTitle = sanitizeAppleScriptString(title);
  const safeMsg = sanitizeAppleScriptString(message);
  try {
    await execFileAsync(
      "/usr/bin/osascript",
      ["-e", `display notification "${safeMsg}" with title "${safeTitle}"`],
      { timeout: 3000 }
    );
    return true;
  } catch {
    return false;
  }
}
