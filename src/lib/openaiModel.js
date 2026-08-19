/** Default model for Ask, signals, fitment, ICP, messaging, and campaigns. */
export const DEFAULT_OPENAI_MODEL = 'gpt-5.6-luna'

export const ASK_OPENAI_MODEL = DEFAULT_OPENAI_MODEL
export const PIPELINE_OPENAI_MODEL = DEFAULT_OPENAI_MODEL

/** GPT-5/o-series models reject explicit temperature (only default=1). */
export const REASONING_MODELS = /^(gpt-5|o1|o3|o4)/i
