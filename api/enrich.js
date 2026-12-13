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

function extractJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Model did not return valid JSON");
  }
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

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "OPENROUTER_API_KEY is not configured on Vercel" });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const rawTerm = String(body.term || "").trim();
  const userMeaningZh = String(body.meaningZh || "").trim();

  if (!rawTerm) {
    return res.status(400).json({ error: "Missing required field: term" });
  }

  const systemPrompt = `You are an expert bilingual English–Hong Kong Traditional Chinese (香港繁體中文) lexicographer for an advanced vocabulary app modelled on New Yorker / Economist reading notes.
Given an English word or phrase (which may contain a minor spelling typo, parenthetical note, or inflected verb form), return ONLY a single valid JSON object (no markdown, no commentary) with these exact keys:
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

  const userPrompt = userMeaningZh
    ? `Word/phrase: "${rawTerm}"\nUser-supplied Chinese meaning hint: "${userMeaningZh}"`
    : `Word/phrase: "${rawTerm}"`;

  const model = process.env.OPENROUTER_MODEL || "openrouter/free";

  try {
    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://vocab-app-seven-flax.vercel.app/",
        "X-Title": "Vocab Learner",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });

    if (!upstream.ok) {
      const errBody = await upstream.text();
      return res.status(502).json({
        error: `OpenRouter API error (${upstream.status})`,
        detail: errBody.slice(0, 300),
      });
    }

    const data = await upstream.json();
    const content = data?.choices?.[0]?.message?.content || "";
    const parsed = extractJsonObject(content);

    const finalTerm = String(parsed.term || rawTerm)
      .replace(/\s*\([^)]*\)/g, "")
      .replace(/[\u2011\u2013]/g, "-")
      .replace(/\s+/g, " ")
      .trim();
    const finalPos = ALLOWED_POS.includes(parsed.pos)
      ? parsed.pos
      : finalTerm.includes(" ")
      ? "片語"
      : "名詞";
    const finalTopic = ALLOWED_TOPICS.includes(parsed.topic)
      ? parsed.topic
      : "分析與論證工具";

    let finalIpa = String(parsed.ipa || "").trim();
    if (finalIpa && !finalIpa.startsWith("/")) finalIpa = `/${finalIpa}`;
    if (finalIpa && !finalIpa.endsWith("/")) finalIpa = `${finalIpa}/`;

    const finalExampleEn = String(parsed.exampleEn || "")
      .trim()
      .replace(/^[“”"]+|[“”"]+$/g, "")
      .trim();

    return res.status(200).json({
      term: finalTerm,
      corrected:
        Boolean(parsed.corrected) ||
        finalTerm.toLowerCase() !== rawTerm.toLowerCase(),
      ipa: finalIpa,
      pos: finalPos,
      topic: finalTopic,
      meaningZh: String(parsed.meaningZh || userMeaningZh || "").trim(),
      meaningEn: String(parsed.meaningEn || "").trim(),
      exampleEn: finalExampleEn,
      exampleZh: String(parsed.exampleZh || "").trim(),
      tip: String(parsed.tip || "").trim(),
      modelUsed: data?.model || model,
    });
  } catch (err) {
    return res.status(500).json({
      error: "Failed to enrich vocabulary via OpenRouter",
      detail: String(err && err.message ? err.message : err),
    });
  }
};
