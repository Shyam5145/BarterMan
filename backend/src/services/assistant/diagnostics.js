import { env } from '../../config/env.js';

export function assistantDebug(event, metadata) {
  if (env.assistantDebug) console.info(`[assistant] ${event}`, metadata);
}
