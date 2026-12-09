/** Product defaults, overridden by the same caller-provided limits as before. */
export const productGenerationLimits = Object.freeze({
  maxRunDurationMs: 600000,
  modelRequestTimeoutMs: 300000,
  maxModelCalls: 12,
  maxToolCalls: 40,
  maxParallelTools: 1,
  maxOutputTokens: 8192,
});
