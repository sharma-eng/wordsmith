export function visualModelRoutes(env = {}) {
  return {
    main: env.CANVAS_MAIN_MODEL || 'gpt-6.2-sol',
    refine: env.CANVAS_REFINE_MODEL || 'gpt-6.2-astra',
    review: env.CANVAS_REVIEW_MODEL || 'gpt-6.2-astra',
  };
}
export function visualReasoning(model, role, env = {}) {
  if (!/^gpt-(?:5|6)|^o[134]/.test(model)) return {};
  const requested =
    role === 'main' ? env.CANVAS_MAIN_EFFORT || 'low' : env.CANVAS_QUALITY_EFFORT || 'high';
  return {
    reasoning: {
      effort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(requested)
        ? requested
        : role === 'main'
          ? 'low'
          : 'high',
    },
  };
}
