import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";

// Override with GEMINI_MODELS="modelA,modelB" (tried in order).
const MODEL_CHAIN: string[] = (process.env.GEMINI_MODELS || "gemini-2.5-flash,gemini-2.5-flash-lite")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

// Tracks temporary cooldowns per model when quota (429) or repeated 503/timeouts occur
const modelCooldownUntil = new Map<string, number>();
const modelConsecutiveTimeouts = new Map<string, number>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Gemini request timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Calls Gemini generateContent with strict timeout, per-model quota circuit breaker,
 * and fallback across models on transient 503/429 errors.
 */
export async function generateWithRetry(
  apiKey: string,
  params: Omit<GenerateContentParameters, "model">,
  timeoutMs = 10_000
): Promise<GenerateContentResponse> {
  const ai = new GoogleGenAI({ apiKey });
  let lastError: unknown = new Error("All Gemini models temporarily in cooldown");
  const now = Date.now();

  for (const model of MODEL_CHAIN) {
    const cooldownUntil = modelCooldownUntil.get(model) ?? 0;
    if (now < cooldownUntil) {
      continue;
    }

    try {
      const res = await withTimeout(
        ai.models.generateContent({ ...params, model }),
        timeoutMs
      );
      modelConsecutiveTimeouts.set(model, 0);
      return res;
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      const msg = err instanceof Error ? err.message : String(err);

      if (status === 429 || msg.includes("RESOURCE_EXHAUSTED")) {
        // Daily quota exhaustion -> 30 min cooldown; minute rate limit -> 2 min cooldown
        const isDaily = /PerDay|per day/i.test(msg);
        modelCooldownUntil.set(model, Date.now() + (isDaily ? 30 * 60_000 : 2 * 60_000));
        continue;
      }

      if (msg.includes("timed out") || status === 503) {
        const count = (modelConsecutiveTimeouts.get(model) ?? 0) + 1;
        modelConsecutiveTimeouts.set(model, count);
        if (count >= 2) {
          modelCooldownUntil.set(model, Date.now() + 3 * 60_000);
        }
        continue;
      }

      if (status !== 404) {
        throw err;
      }
    }
  }

  throw lastError;
}
