export function stackTone(label: string | null | undefined, role: "backend" | "harness"): string {
  const value = String(label ?? "").toLowerCase();
  if (role === "harness") {
    if (/\bpi\b/u.test(value)) return "pi";
    if (/opencode|open code/u.test(value)) return "opencode";
    if (/hermes/u.test(value)) return "hermes";
    if (/manual/u.test(value)) return "manual";
    return "harness";
  }
  if (/cloud|gpt|chatgpt|openai|anthropic|claude/u.test(value)) return "cloud";
  if (/omlx|base mlx/u.test(value)) return "omlx";
  if (/llama\.cpp mtp|llama-cpp-mtp/u.test(value)) return "llamacpp-mtp";
  if (/llama\.cpp|llamacpp|lm studio|lmstudio/u.test(value)) return "llamacpp";
  if (/ollama/u.test(value)) return "ollama";
  if (/source unrecorded|unrecorded/u.test(value)) return "unknown";
  return "backend";
}
