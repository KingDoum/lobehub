/** Explicit project keys are scoped to a channel. Never infer identity from a fuzzy title. */
export const projectKey = (text: string) =>
  /^(?:@[^\s]+\s+)?【项目[：:]([^【】\r\n]{1,48})】/u.exec(text.trimStart())?.[1].trim();
