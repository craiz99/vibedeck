export function formatCountdown(isoOrSeconds?: string | number | null): string {
  if (isoOrSeconds === undefined || isoOrSeconds === null) return "--";
  let diffSec: number;
  if (typeof isoOrSeconds === "number") {
    diffSec = isoOrSeconds > 1e10 ? Math.round((isoOrSeconds - Date.now()) / 1000) : isoOrSeconds;
  } else {
    const parsed = Date.parse(isoOrSeconds);
    if (Number.isNaN(parsed)) return isoOrSeconds.slice(0, 8);
    diffSec = Math.round((parsed - Date.now()) / 1000);
  }
  if (diffSec <= 0) return "NOW";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m`;
}
