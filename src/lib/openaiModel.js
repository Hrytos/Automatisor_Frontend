/** Default chat model for signals, fitment, ICP, Ask, and campaign generation. */
export const DEFAULT_OPENAI_MODEL = 'gpt-5-mini'

/** GPT-5/o-series models reject explicit temperature (only default=1). */
export const REASONING_MODELS = /^(gpt-5|o1|o3|o4)/i
