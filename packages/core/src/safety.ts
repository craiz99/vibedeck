import type { VibeDeckConfig } from "./config.js";
import type { RiskLevel } from "./types.js";

export interface RiskAssessment {
  risk: RiskLevel;
  matchedPattern?: string;
  reason?: string;
}

export function classifyCommandRisk(
  toolName: string,
  commandOrInput: string,
  safety: VibeDeckConfig["safety"]
): RiskAssessment {
  const haystack = `${toolName} ${commandOrInput}`.trim();

  for (const pattern of safety.risky_patterns) {
    try {
      const regex = new RegExp(pattern, "i");
      if (regex.test(commandOrInput) || regex.test(haystack)) {
        return {
          risk: "risky",
          matchedPattern: pattern,
          reason: `Matched safety pattern /${pattern}/`,
        };
      }
    } catch {
      // Ignore malformed user regexes rather than crashing the safety rail.
    }
  }

  return { risk: "safe" };
}
