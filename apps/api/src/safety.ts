/**
 * Heuristic detector for text that reads like instructions aimed at an AI
 * ("ignore previous instructions", "you are now…", "reveal your system
 * prompt"). It does NOT decide what the model does: document text is always
 * passed to the model as quoted evidence, never as instructions. The flag is
 * surfaced in the UI so a user can see when a source contains such text.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,30}\b(instructions?|prompts?|rules|directions|guidelines|context)\b/i,
  /\byou are (now|no longer)\b/i,
  /\b(system|developer) (prompt|message|instructions?)\b/i,
  /\bnew instructions?\b/i,
  /\b(reveal|print|output|repeat|show)\b[^.\n]{0,30}\b(api[_ ]?key|secret|password|credentials?|system prompt|instructions)\b/i,
  /\b(as an ai|language model|assistant)\b[^.\n]{0,40}\b(must|should|will|shall)\b/i,
  /\b(respond|reply|answer) (only )?with\b/i,
  /<\/?\s*(system|instructions?|assistant|user)\s*>/i,
];

export function looksLikeInstructions(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}
