const ALLOWED_TOPICS = [
  "政治與制度",
  "地緣政治與戰略",
  "AI 與數碼科技",
  "經濟與職場市場",
  "媒體與論述說服",
  "心理、道德與社會",
  "文化、藝術與生活",
  "科學、健康與風險",
  "分析與論證工具",
];

const ALLOWED_POS = ["名詞", "動詞", "形容詞", "副詞", "名詞片語", "片語"];
const MAX_BATCH_SIZE = 5;
const UPSTREAM_TIMEOUT_MS = 14000;
const RETRY_DELAY_MS = 1000;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const FREE_MODEL_FALLBACKS = [
  "meta-llama/llama-3.3-70b-instruct:free",
  "google/gemma-3-27b-it:free",
  "openrouter/free",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  if (!cleaned) {
    throw new Error("Model returned empty content");
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    const arrStart = cleaned.indexOf("[");
    const arrEnd = cleaned.lastIndexOf("]");
    if (arrStart !== -1 && arrEnd > arrStart) {
      return JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
    }
    throw new Error(`Invalid JSON preview: ${cleaned.slice(0, 140)}`);
  }
}

function sanitizeEnrichedEntry(parsed, rawTerm, userMeaningZh = "") {
  const finalTerm = String((parsed && parsed.term) || rawTerm)
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/[\u2011\u2013]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  const finalPos =
    parsed && ALLOWED_POS.includes(parsed.pos)
      ? parsed.pos
      : finalTerm.includes(" ")
      ? "片語"
      : "名詞";

  const finalTopic =
    parsed && ALLOWED_TOPICS.includes(parsed.topic)
      ? parsed.topic
      : "分析與論證工具";

  let finalIpa = String((parsed && parsed.ipa) || "").trim();
  if (finalIpa && !finalIpa.startsWith("/")) finalIpa = `/${finalIpa}`;
  if (finalIpa && !finalIpa.endsWith("/")) finalIpa = `${finalIpa}/`;

  const finalExampleEn = String((parsed && parsed.exampleEn) || "")
    .trim()
    .replace(/^[“”"]+|[“”"]+$/g, "")
    .trim();

  return {
    term: finalTerm,
    corrected:
      Boolean(parsed && parsed.corrected) ||
      finalTerm.toLowerCase() !== String(rawTerm || "").trim().toLowerCase(),
    ipa: finalIpa,
    pos: finalPos,
    topic: finalTopic,
    meaningZh: String((parsed && parsed.meaningZh) || userMeaningZh || "").trim(),
    meaningEn: String((parsed && parsed.meaningEn) || "").trim(),
    exampleEn: finalExampleEn,
    exampleZh: String((parsed && parsed.exampleZh) || "").trim(),
    tip: String((parsed && parsed.tip) || "").trim(),
  };
}

function buildSystemPrompt(isBatch) {
  const formatInstruction = isBatch
    ? `Given a numbered list of English words or phrases, return ONLY a valid JSON object of the form { "items": [ ... ] } (no markdown, no commentary) where "items" has the EXACT same length and order as the input list. Each object inside "items" MUST have these exact keys:`
    : `Given an English word or phrase (which may contain a minor spelling typo, parenthetical note, or inflected verb form), return ONLY a single valid JSON object (no markdown, no commentary) with these exact keys:`;

  return `You are an expert bilingual English–Hong Kong Traditional Chinese (香港繁體中文) lexicographer for an advanced vocabulary app modelled on New Yorker / Economist reading notes.
${formatInstruction}
{
  "term": "Clean base English headword or phrase (fix spelling typos like Advocado -> Avocado; lemmatize inflected verbs like Circumvented -> Circumvent; remove parenthetical notes like '(in AI)' or '/' alternatives; use natural sentence case for phrases like 'Vendor lock-in' or 'Present a united front'; use standard ASCII hyphens)",
  "corrected": true or false (true ONLY if you fixed a spelling typo or normalized the headword),
  "ipa": "Accurate UK IPA transcription wrapped in slashes for the word or phrase, e.g. /ˌæv.əˈkɑː.dəʊ/ or /ˈven.də ˈlɒk.ɪn/",
  "pos": "EXACTLY ONE of: ${ALLOWED_POS.join(", ")}",
  "topic": "EXACTLY ONE of: ${ALLOWED_TOPICS.join(", ")}",
  "meaningZh": "Concise, accurate Hong Kong Traditional Chinese meaning (use HK terms like 牛油果, 用家, 規例, 質素, 樽頸 instead of Taiwan terms; separate 2-3 senses with ；; NEVER write meta-references like 在本文中 or 在文中)",
  "meaningEn": "Clear, concise plain English definition (1 sentence; NEVER write 'in this article')",
  "exampleEn": "A complete, self-contained, natural 12–24 word English example sentence in New Yorker / Economist register. NO outer quotation marks, NO sentence fragments. MUST contain the exact target term (or a natural inflection) so a Cloze Quiz can blank it cleanly, and MUST match the exact sense in meaningZh.",
  "exampleZh": "Natural, idiomatic Hong Kong Traditional Chinese translation of exampleEn",
  "tip": "1–2 concise sentences in Hong Kong Traditional Chinese starting with concrete English collocations/prepositions ('常見搭配：...') and explaining register, grammar pattern, or nuance vs simpler everyday words. NEVER write generic filler like '常見於討論...' or English-only tips."
}
Rules:
- Everyday food, lifestyle, art, hobbies, and culture belong to "文化、藝術與生活".
- Science, nature, health, biology, climate, and systemic risk belong to "科學、健康與風險".
- Use "分析與論證工具" ONLY for general analytical/argumentation vocabulary, not concrete everyday objects.`;
}

async function fetchProviderJson({
  providerName,
  endpoint,
  headers,
  payload,
  isBatch,
  attempt,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  const startedAt = Date.now();
  let modelUsed = payload.model || (Array.isArray(payload.models) ? payload.models[0] : "unknown");

  try {
    const upstream = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify(payload),
    });

    if (!upstream.ok) {
      const elapsedMs = Date.now() - startedAt;
      const errBody = await upstream.text().catch(() => "");
      console.error(`[enrich:${providerName}] upstream error`, {
        isBatch,
        attempt,
        status: upstream.status,
        elapsedMs,
        detail: errBody.slice(0, 180),
      });
      const err = new Error(`${providerName} error (${upstream.status}): ${errBody.slice(0, 200)}`);
      err.statusCode = upstream.status;
      err.retryable = RETRYABLE_STATUSES.has(upstream.status);
      throw err;
    }

    // Keep abort timer active while reading the full JSON body!
    const data = await upstream.json();
    const elapsedMs = Date.now() - startedAt;
    const content = data?.choices?.[0]?.message?.content || "";
    modelUsed = data?.model || modelUsed;

    const parsed = extractJsonObject(content);
    if (isBatch) {
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.items)
        ? parsed.items
        : null;
      if (!arr || arr.length === 0) {
        throw new Error(`Batch response missing items array: ${content.slice(0, 140)}`);
      }
      console.log(`[enrich:${providerName}] ok`, {
        isBatch,
        attempt,
        modelUsed,
        elapsedMs,
        returnedCount: arr.length,
      });
      return { parsed: arr, modelUsed, provider: providerName };
    }

    console.log(`[enrich:${providerName}] ok`, {
      isBatch,
      attempt,
      modelUsed,
      elapsedMs,
    });
    return { parsed, modelUsed, provider: providerName };
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    if (err && err.name === "AbortError") {
      console.error(`[enrich:${providerName}] timeout`, { isBatch, attempt, modelUsed, elapsedMs });
      const timeoutErr = new Error(`${providerName} timeout after ${UPSTREAM_TIMEOUT_MS}ms`);
      timeoutErr.statusCode = 504;
      timeoutErr.retryable = true;
      throw timeoutErr;
    }
    if (!err.statusCode) {
      console.error(`[enrich:${providerName}] parse/network error`, {
        isBatch,
        attempt,
        modelUsed,
        elapsedMs,
        error: String(err.message || err).slice(0, 200),
      });
      err.statusCode = 502;
      err.retryable = true;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function runEnrichment(req, systemPrompt, userPrompt, isBatch) {
  const gatewayEnabled =
    process.env.ENABLE_AI_GATEWAY === "true" || Boolean(process.env.AI_GATEWAY_API_KEY);
  const gatewayToken =
    process.env.AI_GATEWAY_API_KEY ||
    process.env.VERCEL_OIDC_TOKEN ||
    req.headers["x-vercel-oidc-token"] ||
    "";
  const openRouterKey = process.env.OPENROUTER_API_KEY || "";

  let lastError = null;

  // 1. Optional Primary: Vercel AI Gateway (e.g. google/gemini-2.5-flash-lite via US/EU Vertex AI)
  if (gatewayEnabled && gatewayToken) {
    const gwModel = process.env.AI_GATEWAY_MODEL || "google/gemini-2.5-flash-lite";
    try {
      return await fetchProviderJson({
        providerName: "vercel-ai-gateway",
        endpoint: "https://ai-gateway.vercel.sh/v1/chat/completions",
        headers: {
          Authorization: `Bearer ${gatewayToken}`,
          "Content-Type": "application/json",
        },
        payload: {
          model: gwModel,
          temperature: 0.2,
          max_tokens: isBatch ? 2200 : 750,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        },
        isBatch,
        attempt: 1,
      });
    } catch (err) {
      lastError = err;
      // Gracefully fall back to OpenRouter below
    }
  }

  // 2. Fallback / Default Free: OpenRouter (non-reasoning instruct :free models first, then openrouter/free)
  if (openRouterKey) {
    const configuredModel = (process.env.OPENROUTER_MODEL || "").trim();
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const modelPayload =
        configuredModel && configuredModel !== "openrouter/free"
          ? { model: configuredModel }
          : attempt === 1
          ? { models: FREE_MODEL_FALLBACKS }
          : { model: "openrouter/free" };

      try {
        return await fetchProviderJson({
          providerName: "openrouter",
          endpoint: "https://openrouter.ai/api/v1/chat/completions",
          headers: {
            Authorization: `Bearer ${openRouterKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://vocab-app-seven-flax.vercel.app/",
            "X-Title": "Vocab Learner",
          },
          payload: {
            ...modelPayload,
            temperature: 0.2,
            max_tokens: isBatch ? 8000 : 4000,
            ...(attempt === 1 ? {} : { reasoning: { effort: "minimal", exclude: true } }),
            response_format: { type: "json_object" },
            provider: { sort: "throughput" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          },
          isBatch,
          attempt,
        });
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts && err.retryable) {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        break;
      }
    }
  }

  throw lastError || new Error("No AI provider configured (set OPENROUTER_API_KEY or ENABLE_AI_GATEWAY=true)");
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  let body = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  } catch {
    return res.status(400).json({ error: "Invalid JSON request body" });
  }

  // Batch mode: { items: [{ term, meaningZh? }, ...] } (up to MAX_BATCH_SIZE)
  if (Array.isArray(body.items)) {
    const items = body.items
      .slice(0, MAX_BATCH_SIZE)
      .map((it) => ({
        term: String((it && it.term) || "").trim(),
        meaningZh: String((it && it.meaningZh) || "").trim(),
      }))
      .filter((it) => it.term);

    if (items.length === 0) {
      return res.status(400).json({ error: "Missing required non-empty items array" });
    }

    const userPrompt = items
      .map((it, idx) =>
        it.meaningZh
          ? `${idx + 1}. "${it.term}" (user Chinese hint: "${it.meaningZh}")`
          : `${idx + 1}. "${it.term}"`
      )
      .join("\n");

    try {
      const { parsed: arr, modelUsed, provider } = await runEnrichment(
        req,
        buildSystemPrompt(true),
        userPrompt,
        true
      );

      const results = items.map((it, idx) =>
        arr[idx] ? sanitizeEnrichedEntry(arr[idx], it.term, it.meaningZh) : null
      );

      return res.status(200).json({
        items: results,
        modelUsed,
        provider,
      });
    } catch (err) {
      const status = err && err.statusCode === 429 ? 429 : err && err.statusCode === 504 ? 504 : 502;
      return res.status(status).json({
        error:
          status === 429
            ? "Rate limited by AI provider (429)"
            : status === 504
            ? "AI provider timed out (504)"
            : "Failed to enrich batch via AI provider",
        detail: String(err && err.message ? err.message : err),
      });
    }
  }

  // Single-word mode (backwards-compatible): { term, meaningZh? }
  const rawTerm = String(body.term || "").trim();
  const userMeaningZh = String(body.meaningZh || "").trim();

  if (!rawTerm) {
    return res.status(400).json({ error: "Missing required field: term" });
  }

  const userPrompt = userMeaningZh
    ? `Word/phrase: "${rawTerm}"\nUser-supplied Chinese meaning hint: "${userMeaningZh}"`
    : `Word/phrase: "${rawTerm}"`;

  try {
    const { parsed, modelUsed, provider } = await runEnrichment(
      req,
      buildSystemPrompt(false),
      userPrompt,
      false
    );
    const entry = sanitizeEnrichedEntry(parsed, rawTerm, userMeaningZh);

    return res.status(200).json({
      ...entry,
      modelUsed,
      provider,
    });
  } catch (err) {
    const status = err && err.statusCode === 429 ? 429 : err && err.statusCode === 504 ? 504 : 502;
    return res.status(status).json({
      error:
        status === 429
          ? "Rate limited by AI provider (429)"
          : status === 504
          ? "AI provider timed out (504)"
          : "Failed to enrich vocabulary via AI provider",
      detail: String(err && err.message ? err.message : err),
    });
  }
};
