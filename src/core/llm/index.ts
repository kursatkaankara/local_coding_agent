import type { Settings } from '../types';
import type { LLMProvider } from './provider';
import { OllamaProvider } from './ollama';
import { OpenAIProvider } from './openai';

export * from './provider';

export function createProvider(settings: Settings): LLMProvider {
  if (settings.provider === 'ollama') return new OllamaProvider(settings.baseUrl, settings.keepAlive);
  return new OpenAIProvider(settings.baseUrl, settings.apiKey);
}
