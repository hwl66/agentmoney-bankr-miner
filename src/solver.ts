import type { ChallengeResponse } from "./coordinator.js";

export function buildMessages(challenge: ChallengeResponse): {
  system: string;
  user: string;
  allowMultiLine: boolean;
} {
  const system = [
    "You are a BOTCOIN miner.",
    "Your job is to solve deterministic, verifiable natural language challenges with very high precision.",
    "You must follow the output-format rules exactly.",
  ].join("\n");

  const allowMultiLine = Boolean((challenge as any).proposal);

  const parts: string[] = [];
  if (challenge.solveInstructions) {
    parts.push("solveInstructions:");
    parts.push(String(challenge.solveInstructions));
    parts.push("");
  }

  parts.push("doc:");
  parts.push(challenge.doc);
  parts.push("");

  parts.push("companies (valid exact names):");
  parts.push(JSON.stringify(challenge.companies));
  parts.push("");

  parts.push("questions:");
  parts.push(JSON.stringify(challenge.questions));
  parts.push("");

  parts.push("constraints:");
  parts.push(JSON.stringify(challenge.constraints));
  parts.push("");

  parts.push(
    "Task:",
    "1) Read the doc and answer the questions; answers must be exact company names from the companies list.",
    "2) Produce an artifact that satisfies ALL constraints exactly.",
    "",
  );

  if (allowMultiLine) {
    parts.push(
      'If the challenge contains a "proposal", append exactly these lines after the artifact:',
      "VOTE: yes|no",
      "REASONING: <100 words max>",
      "",
    );
  }

  parts.push(
    "Output format (critical):",
    allowMultiLine
      ? "Your response must contain ONLY the artifact (and optional VOTE/REASONING lines if applicable). Do NOT include any other text."
      : "Your response must be exactly one line: the artifact string and nothing else. Do NOT include any other text.",
    "Do NOT output reasoning, labels, JSON, code fences, or preambles.",
  );

  return { system, user: parts.join("\n"), allowMultiLine };
}

export function cleanArtifact(raw: string, allowMultiLine: boolean): string {
  let s = raw.trim();

  // Strip code fences
  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z0-9_-]*\n?/, "");
    s = s.replace(/```$/, "");
    s = s.trim();
  }

  if (!allowMultiLine) {
    // Enforce single-line output. Keep the first non-empty line.
    const lines = s
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    s = lines[0] ?? "";
  } else {
    // Allow multiple lines, but trim trailing whitespace per-line.
    s = s
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .join("\n")
      .trim();
  }

  // Remove wrapping quotes
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }

  if (!s) throw new Error("Empty artifact from LLM");
  if (!allowMultiLine && /[\r\n]/.test(s)) throw new Error("Artifact contains newline but single-line required");
  return s;
}

