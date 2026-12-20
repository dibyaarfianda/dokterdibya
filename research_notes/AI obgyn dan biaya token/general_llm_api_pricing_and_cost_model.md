# General-purpose LLM API pricing and cost model for a patient-facing ob-gyn assistant in Bahasa Indonesia (as of 20 December 2026)

All prices are USD per 1 million tokens (MTok), list price, standard tier, read from the official page on **20 December 2026** unless stated. "Cached" = price of input tokens read from the prompt cache. Confidence labels: [High] = read on the official page today; [Medium] = official page read but partly truncated or ambiguous; [Low] = secondary source or inference.

Pages that could NOT be read for prices (numbers missing, not invented): Amazon Nova per-token table (Bedrock and Nova pricing pages loaded, but the rate tables were not in the extracted text), Groq full price list (only two models shown), Together/Fireworks Llama rows (no Llama model is listed in their serverless tables), Sahabat-AI (no public API price found), xAI tool/search fees, Mistral batch tab.

## 1. Exact current list prices from the official pricing pages

### Takeaway
The lineup named in the brief is confirmed for Anthropic (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5). Three price bands exist across vendors: frontier about $8 in / $40 out, mid tier about $2 / $10, and budget about $0.10 / $0.50 (Claude Haiku 5.5, GPT-6 Luna, Gemini 2.5 Flash-Lite, Mistral 5 Nano), an 80x spread between top and bottom.

### Cited Findings

**Anthropic (Claude API, first party)** [High] — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)

| Model | Input | 5-min cache write | 1-h cache write | Cache read | Output | Batch in / out |
|---|---|---|---|---|---|---|
| Claude Fable 5.2 | 8 | 10 | 16 | 0.20 | 40 | 4 / 20 |
| Claude Opus 5.5 | 4 | 5 | 8 | 0.20 | 20 | 2 / 10 |
| Claude Sonnet 5.5 | 2 | 2.50 | 4 | 0.10 | 10 | 1 / 5 |
| Claude Haiku 5.5 (prompt up to 100k tokens) | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 | 0.05 / 0.25 |
| Claude Haiku 5.5 (prompt over 100k tokens) | 0.50 | 0.625 | 1 | 0.05 | 2.50 | 0.25 / 1.25 |
| Claude Haiku 4.5 (older, still listed) | 1 | 1.25 | 2 | 0.10 | 5 | 0.50 / 2.50 |
| Claude Sonnet 5 (older) | 2 | 2.50 | 4 | 0.20 | 10 | 1 / 5 |
| Claude Opus 5 (older) | 5 | 6.25 | 10 | 0.50 | 25 | 2.50 / 12.50 |

- Also listed: Claude Mythos 5.2 at the same price as Fable 5.2 but "limited availability" (verified organizations only); Fable 5.1 and Fable 5 at $10 / $50 — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)
- Cache write = 1.25x input (5 min) or 2x input (1 hour); cache read = 0.025x (Fable 5.2), 0.05x (Opus 5.5, Sonnet 5.5), 0.1x (others). "The 5-minute cache saves money after one read, and the 1-hour cache after two." — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)
- Batch API: 50% off input and output; batch and caching discounts stack — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)
- Data residency: `inference_geo: "us"` costs 1.1x on all token categories; global routing (default) is standard price. Regional and multi-region endpoints on Bedrock and Google Cloud (Google managed) carry a 10% premium over global endpoints — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)
- No free tier; minimum credit purchase $5 — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing)

**OpenAI** [High] — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing). The marketing page [openai.com/api/pricing](https://openai.com/api/pricing/) no longer shows token prices; the docs page does.

| Model (tier) | Input | Cached input | Output |
|---|---|---|---|
| gpt-6.3-astra (flagship) | 8.00 | 0.40 | 40.00 |
| gpt-6.2-astra | 8.00 | 0.40 | 40.00 |
| gpt-6.2-sol (mid) | 2.00 | 0.10 | 10.00 |
| gpt-6.1-sol | 2.00 | 0.10 | 10.00 |
| gpt-6.1-terra (small) | 1.00 | 0.05 | 5.00 |
| gpt-6-luna (smallest) | 0.10 | 0.01 | 0.50 |
| gpt-5.4-mini (older) | 0.75 | 0.075 | 4.50 |
| gpt-5.4-nano (older) | 0.20 | 0.02 | 1.25 |
| gpt-4o-mini (legacy) | 0.15 | 0.075 | 0.60 |

- OpenAI no longer uses the names "mini" and "nano" for its current generation; the tiers are Astra, Sol, Terra, Luna — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing)
- Prices above are for prompts up to 272K input tokens; long-context rates are higher (gpt-6.3-astra: 16 / 0.80 / 60) — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing)
- Batch: gpt-6.3-astra is 4.00 / 0.20 / 20.00, i.e. 50% off. Background requests: 30% off (2-hour window) or 40% off (8-hour window) on selected models. Fast mode is about 2x standard — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing)
- Regional processing (data residency) adds 10% for models released on or after 5 March 2026 — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing)

**Google Gemini (Gemini API / AI Studio, paid tier)** [Medium: the page is long, the last 20% was not read, and it does not label the Gemini 4 code names as Pro/Flash/Flash-Lite] — [Gemini API pricing](https://aistudio.google.com/docs/pricing) (ai.google.dev/gemini-api/docs/pricing now redirects here)

| Model | Input | Cached input | Output | Batch in / out | Free tier |
|---|---|---|---|---|---|
| Gemini 4 Carbon (gemini-4-carbon) | 4.00 | 0.20 (implicit caching only) | 20.00 | 2.00 / 10.00 | No |
| Gemini 4 Neon (gemini-4-neon) | 3.00 | 0.15 | 15.00 | 1.50 / 7.50 | No |
| Gemini 4 Hydrogen (gemini-4-hydrogen) and Gemini Helium | 1.50 | 0.075 | 7.50 | 0.75 / 3.75 | Yes |
| Gemini 3.1 Pro Preview (prompt up to 200k) | 2.00 | 0.20 | 12.00 | 1.00 / 6.00 | No |
| Gemini 3.8 Flash and 3.6 Flash, until 31 Dec 2026 | 0.75 | 0.075 | 3.75 | 0.375 / 1.875 | Yes |
| Gemini 3.8 Flash and 3.6 Flash, from 1 Jan 2027 | 1.50 | 0.15 | 7.50 | 0.75 / 3.75 | Yes |
| Gemini 3.5 Flash-Lite | 0.30 | 0.03 | 2.50 | 0.15 / 1.25 | Yes |
| Gemini 3.1 Flash-Lite | 0.25 | 0.025 | 1.50 | 0.125 / 0.75 | Yes |
| Gemini 2.5 Flash-Lite | 0.10 | 0.01 | 0.40 | 0.05 / 0.20 | Yes |

- Gemini 3.8 Flash and 3.6 Flash prices double on 1 January 2027; from 12 January 2027 cache writes on Gemini 4 models cost 1.25x base input — [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- Explicit cache storage is charged per hour ($0.50 to $4.50 per 1M tokens per hour depending on model) — [Gemini API pricing](https://aistudio.google.com/docs/pricing)

**xAI Grok** [High for token prices] — [xAI models and pricing](https://docs.grok.com/docs/models) (docs.x.ai redirects here)

| Model (prompt under 200k) | Input | Cached input | Output |
|---|---|---|---|
| grok-4.7 | 2.00 | 0.50 | 6.00 |
| grok-4.6 | 2.00 | 0.50 | 6.00 |
| grok-4.5 | 2.00 | 0.30 | 6.00 |
| grok-4.3 | 1.25 | 0.20 | 2.50 |

- Prompts of 200k tokens or more are billed at double rates for all tokens. The page lists no batch discount and no search-tool price — [xAI models and pricing](https://docs.grok.com/docs/models)

**Mistral** [High for standard prices] — [Mistral inference pricing](https://docs.mistral.ai/inference/pricing)

| Model | Input | Cached input | Output |
|---|---|---|---|
| Mistral Large 4 | 0.70 | 0.07 | 2.10 |
| Mistral 5 Flash | 0.21 | 0.025 | 0.60 |
| Mistral 5 Nano | 0.105 | 0.0125 | 0.30 |
| Mistral Small 4 | 0.15 | not listed | 0.60 |
| Magistral Medium | 2.00 | not listed | 5.00 |

- Batch processing is 50% off; cached input cuts input cost by up to 90%; regional inference (global or EU endpoints) is +10% — [Mistral pricing](https://mistral.ai/pricing), [Mistral inference pricing](https://docs.mistral.ai/inference/pricing)
- Conflict: the marketing page says "Mistral Large costs $0.5 /M tokens in and $1.5 /M tokens out" — [Mistral pricing](https://mistral.ai/pricing); the docs table says Mistral Large 4 is $0.70 / $2.10 — [Mistral inference pricing](https://docs.mistral.ai/inference/pricing). Not resolved; needs verification.

**DeepSeek** [High] — [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)

| Model | Period | Input (cache hit) | Input (cache miss) | Output |
|---|---|---|---|---|
| deepseek-v4-pro (DeepSeek-V4-Pro-0813) | Peak | 0.044 | 1.32 | 3.96 |
| deepseek-v4-pro | Off-peak | 0.022 | 0.66 | 1.98 |
| deepseek-flash (DeepSeek-V4.1-Flash-1214) | Peak | 0.006 | 0.30 | 1.20 |
| deepseek-flash | Off-peak | 0.003 | 0.15 | 0.60 |

- Peak hours are 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday, excluding Chinese public holidays; off-peak is half price — [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)

**Open-weight models via hosts** [High for the rows shown]

| Model | Host | Input | Cached input | Output | Source |
|---|---|---|---|---|---|
| Qwen 4 Max | Fireworks | 1.50 | 0.075 | 4.50 | [Fireworks pricing](https://fireworks.ai/pricing) |
| Qwen 3.8 Max | Fireworks | 2.00 | 0.25 | 6.00 | [Fireworks pricing](https://fireworks.ai/pricing) |
| Qwen3.5 9B | Together | 0.17 | not listed | 0.25 | [Together pricing](https://www.together.ai/pricing) |
| Muse Spark Open (Meta) | Together / Fireworks | 1.25 | 0.15 | 4.25 | [Together pricing](https://www.together.ai/pricing), [Fireworks pricing](https://fireworks.ai/pricing) |
| Muse Glimmer 30B (Meta) | Together | 0.35 | 0.04 | 1.50 | [Together pricing](https://www.together.ai/pricing) |
| DeepSeek V4.1 Flash 1214 | Fireworks | 0.15 | 0.003 | 0.60 | [Fireworks pricing](https://fireworks.ai/pricing) |
| DeepSeek V4.1 Flash 1214 | Together | 0.24 | 0.0048 | 0.96 | [Together pricing](https://www.together.ai/pricing) |
| GPT OSS 120B | Fireworks | 0.15 | 0.015 | 0.60 | [Fireworks pricing](https://fireworks.ai/pricing) |
| GPT OSS 120B | Groq | 0.33 | not listed | 0.71 | [Groq models](https://console.groq.com/docs/models) |
| GPT OSS 20B | Groq | 0.17 | not listed | 0.36 | [Groq models](https://console.groq.com/docs/models) |
| GLM 5.3 | Fireworks | 1.40 | 0.26 | 4.40 | [Fireworks pricing](https://fireworks.ai/pricing) |
| Kimi K3.1 Pro | Together / Fireworks | 2.00 | 0.20 | 10.00 | [Together pricing](https://www.together.ai/pricing) |

- No Meta Llama model appears in the serverless chat tables of Together or Fireworks; Meta's listed models are "Muse" — [Together pricing](https://www.together.ai/pricing), [Fireworks pricing](https://fireworks.ai/pricing)
- Groq lists Llama 3.3 70B and Llama 3.1 8B as Enterprise with price via "ContactSales" — [Groq models](https://console.groq.com/docs/models)
- Fireworks: cached input bills at 50% off by default with deeper discounts on some models; Spot and Flex are 50% off standard; no batch price stated — [Fireworks pricing](https://fireworks.ai/pricing)

**Southeast Asian models**
- SEA-LION has an OpenAI-compatible API with a trial key; the page states no price; rate limit "10 requests per minute per user" as of 4 June 2026; example model Qwen-SEA-LION-v5-27B — [SEA-LION API guide](https://docs.sea-lion.ai/guides/inferencing/api)
- Sahabat-AI is a 70-billion-parameter open-source model from GoTo and Indosat, available on sahabat-ai.com and in the GoPay app; no per-token API price was found — [IT Brief Asia](https://itbrief.asia/story/indonesia-launches-sahabat-ai-app-to-drive-local-ai) [Low: secondary source, launch coverage only]

**Amazon Nova**
- Bedrock batch inference is "at a 50% lower price compared to on-demand inference pricing" for select models including Amazon's — [Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)
- Per-token Nova prices: not captured (see Gaps).

### Inferences
- OpenAI and Anthropic have converged on identical list prices per tier: Fable 5.2 = GPT-6.3 Astra ($8/$40), Sonnet 5.5 = GPT-6.2 Sol ($2/$10), Haiku 5.5 = GPT-6 Luna ($0.10/$0.50). Choice between them will rest on quality, terms and tokenizer, not on list price.
- 10 rpm on the SEA-LION trial API is too low for a production patient portal; it is suited to evaluation only.
- DeepSeek peak hours convert to 08:00–11:00 and 13:00–17:00 WIB on weekdays, which covers most clinic daytime; an Indonesian daytime service should budget at the peak price, evening traffic at off-peak.

### Gaps
- Amazon Nova per-token prices (Micro, Lite, Pro, Premier, Nova 2): the official pages loaded but the price tables were not in the extracted text. **Needs verification** on [Amazon Bedrock pricing](https://aws.amazon.com/bedrock/pricing/).
- Groq complete price list, xAI batch discount and search-tool fees, Mistral batch table, Together batch prices: not shown in the fetched text.
- Whether Gemini 4 "Carbon / Neon / Hydrogen" map to Pro / Flash / Flash-Lite: the pricing page does not say.
- Vertex AI prices for Gemini (may differ from the Gemini API) were not read.
- Sahabat-AI API availability and price: no official source found.

## 2. Healthcare-relevant terms: retention, training, BAA/HIPAA, data residency, Indonesia/Singapore regions

### Takeaway
No first-party API of the three largest vendors offers inference pinned to Indonesia or Singapore; Anthropic's only pinned geography is the US. The one in-region Jakarta option confirmed today is Amazon Nova Pro and Nova Lite on Bedrock. The Gemini API terms prohibit use "in clinical practice, to provide medical advice", which is a direct obstacle for an ob-gyn assistant on that channel.

### Cited Findings
- Anthropic: "By default, we will not use your inputs or outputs from our commercial products" to train models; feedback (thumbs up/down) conversations may be stored up to 5 years — [Anthropic privacy center](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training) [High]
- Anthropic inference geo: only `"global"` (default) and `"us"`; workspace geo (storage at rest): only `"us"`. No Asia option — [Claude data residency](https://platform.claude.com/docs/en/manage-claude/data-residency) [High]
- Anthropic offers three data-handling arrangements: Legacy zero data retention, HIPAA readiness, Enterprise Frontier Safeguards. HIPAA-ready access can be enabled in the Console with Anthropic's standard BAA or via sales for a custom BAA; it is enforced at organization level — [Claude API and data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) [High]
- Claude Fable 5.2, Mythos 5.2, Fable 5.1, Mythos 5.1, Fable 5, Mythos 5 "require 30-day data retention and are not available under Legacy ZDR unless expressly authorized by Anthropic" — [Claude API and data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) [High]
- On Bedrock and Google Cloud (Google managed), the cloud provider is the data processor, not Anthropic — [Claude API and data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) [High]
- OpenAI: "data sent to the OpenAI API is not used to train or improve OpenAI models" unless opted in; abuse-monitoring logs retained up to 30 days; Zero Data Retention needs prior OpenAI approval; `/v1/chat/completions` and `/v1/responses` are ZDR-eligible, `/v1/batches` and `/v1/files` are not; live-internet web search "is not HIPAA eligible and is not covered by a BAA" — [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) [High]
- Google Gemini API, paid services: Google does not use prompts or responses to improve products; logs them "for a limited period of time" for abuse detection (period not stated). Unpaid services: content IS used to improve products and human reviewers may read it — [Gemini API terms](https://aistudio.google.com/docs/terms) [High]
- Google Gemini API terms: "You may not use the Services in clinical practice, to provide medical advice, or" [sentence truncated in the fetched text] — [Gemini API terms](https://aistudio.google.com/docs/terms) [Medium: quote is truncated; read the full clause before relying on it]
- Vertex AI: Singapore (asia-southeast1) is a column in the Asia Pacific availability tables for Gemini and for Anthropic partner models, but the cells were blank in the fetched text; Jakarta (asia-southeast2) does not appear in any table on that page — [Vertex AI locations](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/locations) [Medium]
- Amazon Bedrock, Jakarta (ap-southeast-3): Nova Pro and Nova Lite are available in-Region and via Geo cross-Region; Claude Fable 5.2 and Claude Haiku 5.5 are available only via Global cross-Region inference in both Jakarta and Singapore; Singapore has no in-Region support for the Claude or Nova models seen — [Bedrock regional availability](https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html) [Medium: page is very long, only the first part was read; Opus 5.5 and Sonnet 5.5 rows were not seen]
- Groq states SOC 2 Type II compliance and 13 data centers — [Groq pricing page](https://groq.com/pricing) [High for the statement, not verified which locations]

### Inferences
- A "global cross-Region" Bedrock profile called from Jakarta does not keep the data in Indonesia; only the in-Region Nova Pro / Nova Lite rows do.
- Using the frontier Claude tier (Fable 5.2) means accepting 30-day retention; if zero retention is a requirement, Opus 5.5, Sonnet 5.5 or Haiku 5.5 are the Claude candidates.
- HIPAA and a BAA are US constructs. For an Indonesian clinic the binding rules are Indonesian (personal data protection law and health-data rules); a BAA is evidence of vendor controls, not legal compliance in Indonesia. This needs verification by a legal adviser; no Indonesian legal source was read in this research.
- Free tiers (Gemini unpaid) must not be used with patient data, because the content is used for product improvement and may be read by reviewers.

### Gaps
- Anthropic's default retention period for standard (non-ZDR) API traffic was not read (the page points to a separate commercial retention article).
- OpenAI's list of data residency regions (whether Singapore, Japan or India are included) was not on the page read.
- Vertex AI terms for healthcare use, and which Gemini and Claude models actually run in Singapore: cells were blank; needs verification.
- Azure (Southeast Asia / Indonesia Central regions) model availability: not researched.
- Retention and training terms of DeepSeek, xAI, Mistral, Together, Fireworks, Groq, SEA-LION: not read. DeepSeek processes data in China per general knowledge, but no official page was read here; needs verification.
- Indonesian data-localization requirements for health data: not researched.

## 3. Bahasa Indonesia quality evidence

### Takeaway
There is no public benchmark found that compares the current frontier models (Claude, GPT, Gemini) on Indonesian medical question answering. SEA-HELM ranks open-weight models and is the only maintained Southeast Asian leaderboard found; its Indonesian scores could not be read.

### Cited Findings
- SEA-HELM (Southeast Asian Holistic Evaluation of Language Models), hosted by AI Singapore, last updated 24 November 2026. Visible ranking order: SEA-LION v5 (Qwen, 397B), Qwen 3.5 (397B), Inkling (975B), DeepSeek V4 Pro, Gemma 4 (31B), GLM 5.3, SEA-LION v5 (27B), Muse Glimmer (30B), MiniMax M3, Qwen 3.8 (27B). The changelog mentions GPT 6 and Gemini 4 results as newly added, without scores in the text read — [SEA-HELM leaderboard](https://leaderboard.sea-lion.ai/) [Medium: scores and per-language columns not visible]
- A pilot study tested AI tools including Claude on 30 expert-validated UKMPPD (Indonesian medical licensing exam) orthopaedics questions, each run five times, in August–September 2024; results varied by platform — [eJKI, FK UI](https://ejki.fk.ui.ac.id/index.php/journal/article/download/1229/231/6434) [Low: small, old models, search-snippet level only]
- IndoNutriQA: 911 expert-curated Indonesian clinical nutrition question-answer pairs, eight LLMs evaluated zero-shot and five-shot — [arXiv 2610.31256](https://arxiv.org/pdf/2610.31256) [Low: model list and results not read]
- IndoRad-VQA (June 2026) tests seven open-source vision-language models in English and Indonesian and reports that a model can answer the English question correctly yet fail the Indonesian equivalent — [arXiv 2606.03693](https://arxiv.org/html/2606.03693) [Low: snippet level]

### Inferences
- The English-to-Indonesian drop reported for open vision models is a reason to test any candidate on the clinic's own Indonesian ob-gyn questions before choosing; vendor price tiers do not predict Indonesian medical accuracy.
- SEA-LION v5 ranking first on SEA-HELM suggests a regionally tuned open model can beat larger general open models on Southeast Asian tasks, but the leaderboard view read does not show how it compares with closed frontier models.

### Gaps
- Exact SEA-HELM overall and Indonesian scores; position of Claude, GPT and Gemini on it.
- Any published evaluation of current-generation models on Indonesian obstetrics/gynecology questions: none found.
- Sahabat-AI benchmark results: not found.

## 4. Token arithmetic and cost model

### Takeaway
For the stated scenario (3,400 input + 350 output tokens) one answer costs from about Rp 6 (Haiku 5.5, GPT-6 Luna, Gemini 2.5 Flash-Lite, Mistral 5 Nano) to about Rp 760 (Fable 5.2, GPT-6.3 Astra) without caching. Even at 10,000 answers a month the budget tier costs under Rp 100,000 and the mid tier (Sonnet 5.5, GPT-6.2 Sol) under Rp 1.9 million before tax.

### Cited Findings
- Exchange rate: JISDOR Rp 18,387 per USD on 10 December 2026 — [Kontan](https://investasi.kontan.co.id/news/rupiah-spot-dan-jisdor-kompak-menguat-begini-proyeksinya-untuk-jumat-1112); spot Rp 18,441.7 on 17 December 2026 — [Databoks Katadata](https://databoks.katadata.co.id/datapublish/2026/12/17/nilai-tukar-rupiah-jisdor-per-dolar-as). [Medium: news reports of the BI rate, not the BI page itself; no figure found for 18–20 December.] **Working rate used below: Rp 18,400 per USD.** Official source to recheck: [Bank Indonesia JISDOR](https://www.bi.go.id/id/statistik/informasi-kurs/jisdor/Default.aspx)
- Tokenizer: Claude 4.7 and later models use a newer tokenizer that "produces approximately 30% more tokens for the same text"; token counts depend on tokenizer, language and content — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing) [High]
- A low-resource-language paper notes that GPT-4's cl100k_base tokenizer tends to split Indonesian, Turkish and Malay words into more fragments than English — [arXiv 2412.06926](https://arxiv.org/pdf/2412.06926v2) [Low: snippet only, no ratio given]
- Papers on Indonesian tokenization exist (syllable-based vs BPE) but the tokens-per-word figures were not in the text read — [arXiv 2601.11643](https://arxiv.org/html/2601.11643v1) [Low]
- All per-token prices used below are from the tables in section 1 (same sources).

**Arithmetic (shown once, then applied to every model)**

- Input per answer = 1,500 (system prompt, cacheable) + 1,000 (patient record) + 800 (history) + 100 (question) = **3,400 tokens**. Output = **350 tokens**.
- Without caching: cost = (3,400 × input price + 350 × output price) ÷ 1,000,000.
- With caching, steady state (system prompt read from cache every time): cost = (1,500 × cache-read price + 1,900 × input price + 350 × output price) ÷ 1,000,000.
- Example, Claude Sonnet 5.5: no cache = (3,400 × 2 + 350 × 10) ÷ 1e6 = (6,800 + 3,500) ÷ 1e6 = **$0.010300** = Rp 189.52. Cached = (1,500 × 0.10 + 1,900 × 2 + 350 × 10) ÷ 1e6 = (150 + 3,800 + 3,500) ÷ 1e6 = **$0.007450** = Rp 137.08.
- Example, Claude Haiku 5.5: no cache = (3,400 × 0.10 + 350 × 0.50) ÷ 1e6 = (340 + 175) ÷ 1e6 = **$0.000515** = Rp 9.48. Cached = (15 + 190 + 175) ÷ 1e6 = **$0.000380** = Rp 6.99.
- Monthly cost = cost per answer × number of answers. IDR = USD × 18,400. Tax not included.

**Cost per answer**

| Model | USD no cache | USD cached | IDR no cache | IDR cached |
|---|---|---|---|---|
| Claude Fable 5.2 | 0.041200 | 0.029500 | 758.08 | 542.80 |
| Claude Opus 5.5 | 0.020600 | 0.014900 | 379.04 | 274.16 |
| Claude Sonnet 5.5 | 0.010300 | 0.007450 | 189.52 | 137.08 |
| Claude Haiku 5.5 | 0.000515 | 0.000380 | 9.48 | 6.99 |
| Claude Haiku 4.5 | 0.005150 | 0.003800 | 94.76 | 69.92 |
| GPT-6.3 Astra | 0.041200 | 0.029800 | 758.08 | 548.32 |
| GPT-6.2 Sol | 0.010300 | 0.007450 | 189.52 | 137.08 |
| GPT-6.1 Terra | 0.005150 | 0.003725 | 94.76 | 68.54 |
| GPT-6 Luna | 0.000515 | 0.000380 | 9.48 | 6.99 |
| Gemini 4 Carbon | 0.020600 | 0.014900 | 379.04 | 274.16 |
| Gemini 4 Neon | 0.015450 | 0.011175 | 284.28 | 205.62 |
| Gemini 4 Hydrogen / Helium | 0.007725 | 0.005587 | 142.14 | 102.81 |
| Gemini 3.8 Flash (until 31 Dec 2026) | 0.003863 | 0.002850 | 71.07 | 52.44 |
| Gemini 3.8 Flash (from 1 Jan 2027) | 0.007725 | 0.005700 | 142.14 | 104.88 |
| Gemini 3.5 Flash-Lite | 0.001895 | 0.001490 | 34.87 | 27.42 |
| Gemini 2.5 Flash-Lite | 0.000480 | 0.000345 | 8.83 | 6.35 |
| Grok 4.7 | 0.008900 | 0.006650 | 163.76 | 122.36 |
| Grok 4.3 | 0.005125 | 0.003550 | 94.30 | 65.32 |
| Mistral Large 4 | 0.003115 | 0.002170 | 57.32 | 39.93 |
| Mistral 5 Flash | 0.000924 | 0.000647 | 17.00 | 11.90 |
| Mistral 5 Nano | 0.000462 | 0.000323 | 8.50 | 5.95 |
| DeepSeek V4 Pro (peak) | 0.005874 | 0.003960 | 108.08 | 72.86 |
| DeepSeek V4 Pro (off-peak) | 0.002937 | 0.001980 | 54.04 | 36.43 |
| DeepSeek V4.1 Flash (peak) | 0.001440 | 0.000999 | 26.50 | 18.38 |
| DeepSeek V4.1 Flash (off-peak) | 0.000720 | 0.000500 | 13.25 | 9.19 |
| Qwen 4 Max (Fireworks) | 0.006675 | 0.004537 | 122.82 | 83.49 |
| Muse Spark Open (Together/Fireworks) | 0.005738 | 0.004087 | 105.57 | 75.21 |
| GPT OSS 120B (Fireworks) | 0.000720 | 0.000517 | 13.25 | 9.52 |
| GPT OSS 120B (Groq) | 0.001370 | no cache price listed | 25.22 | n/a |

**Monthly cost, USD (IDR), before tax**

| Model | 500 answers, no cache | 500, cached | 3,000, no cache | 3,000, cached | 10,000, no cache | 10,000, cached |
|---|---|---|---|---|---|---|
| Claude Fable 5.2 | 20.60 (379,040) | 14.75 (271,400) | 123.60 (2,274,240) | 88.50 (1,628,400) | 412.00 (7,580,800) | 295.00 (5,428,000) |
| Claude Opus 5.5 | 10.30 (189,520) | 7.45 (137,080) | 61.80 (1,137,120) | 44.70 (822,480) | 206.00 (3,790,400) | 149.00 (2,741,600) |
| Claude Sonnet 5.5 | 5.15 (94,760) | 3.73 (68,540) | 30.90 (568,560) | 22.35 (411,240) | 103.00 (1,895,200) | 74.50 (1,370,800) |
| Claude Haiku 5.5 | 0.26 (4,738) | 0.19 (3,496) | 1.55 (28,428) | 1.14 (20,976) | 5.15 (94,760) | 3.80 (69,920) |
| Claude Haiku 4.5 | 2.58 (47,380) | 1.90 (34,960) | 15.45 (284,280) | 11.40 (209,760) | 51.50 (947,600) | 38.00 (699,200) |
| GPT-6.3 Astra | 20.60 (379,040) | 14.90 (274,160) | 123.60 (2,274,240) | 89.40 (1,644,960) | 412.00 (7,580,800) | 298.00 (5,483,200) |
| GPT-6.2 Sol | 5.15 (94,760) | 3.73 (68,540) | 30.90 (568,560) | 22.35 (411,240) | 103.00 (1,895,200) | 74.50 (1,370,800) |
| GPT-6.1 Terra | 2.58 (47,380) | 1.86 (34,270) | 15.45 (284,280) | 11.18 (205,620) | 51.50 (947,600) | 37.25 (685,400) |
| GPT-6 Luna | 0.26 (4,738) | 0.19 (3,496) | 1.55 (28,428) | 1.14 (20,976) | 5.15 (94,760) | 3.80 (69,920) |
| Gemini 4 Carbon | 10.30 (189,520) | 7.45 (137,080) | 61.80 (1,137,120) | 44.70 (822,480) | 206.00 (3,790,400) | 149.00 (2,741,600) |
| Gemini 4 Neon | 7.73 (142,140) | 5.59 (102,810) | 46.35 (852,840) | 33.52 (616,860) | 154.50 (2,842,800) | 111.75 (2,056,200) |
| Gemini 4 Hydrogen / Helium | 3.86 (71,070) | 2.79 (51,405) | 23.18 (426,420) | 16.76 (308,430) | 77.25 (1,421,400) | 55.87 (1,028,100) |
| Gemini 3.8 Flash (2026 price) | 1.93 (35,535) | 1.43 (26,220) | 11.59 (213,210) | 8.55 (157,320) | 38.63 (710,700) | 28.50 (524,400) |
| Gemini 3.8 Flash (2027 price) | 3.86 (71,070) | 2.85 (52,440) | 23.18 (426,420) | 17.10 (314,640) | 77.25 (1,421,400) | 57.00 (1,048,800) |
| Gemini 3.5 Flash-Lite | 0.95 (17,434) | 0.74 (13,708) | 5.69 (104,604) | 4.47 (82,248) | 18.95 (348,680) | 14.90 (274,160) |
| Gemini 2.5 Flash-Lite | 0.24 (4,416) | 0.17 (3,174) | 1.44 (26,496) | 1.03 (19,044) | 4.80 (88,320) | 3.45 (63,480) |
| Grok 4.7 | 4.45 (81,880) | 3.32 (61,180) | 26.70 (491,280) | 19.95 (367,080) | 89.00 (1,637,600) | 66.50 (1,223,600) |
| Grok 4.3 | 2.56 (47,150) | 1.78 (32,660) | 15.38 (282,900) | 10.65 (195,960) | 51.25 (943,000) | 35.50 (653,200) |
| Mistral Large 4 | 1.56 (28,658) | 1.08 (19,964) | 9.35 (171,948) | 6.51 (119,784) | 31.15 (573,160) | 21.70 (399,280) |
| Mistral 5 Flash | 0.46 (8,501) | 0.32 (5,948) | 2.77 (51,005) | 1.94 (35,687) | 9.24 (170,016) | 6.47 (118,956) |
| Mistral 5 Nano | 0.23 (4,250) | 0.16 (2,974) | 1.39 (25,502) | 0.97 (17,843) | 4.62 (85,008) | 3.23 (59,478) |
| DeepSeek V4 Pro (peak) | 2.94 (54,041) | 1.98 (36,432) | 17.62 (324,245) | 11.88 (218,592) | 58.74 (1,080,816) | 39.60 (728,640) |
| DeepSeek V4.1 Flash (peak) | 0.72 (13,248) | 0.50 (9,191) | 4.32 (79,488) | 3.00 (55,145) | 14.40 (264,960) | 9.99 (183,816) |
| Qwen 4 Max (Fireworks) | 3.34 (61,410) | 2.27 (41,745) | 20.03 (368,460) | 13.61 (250,470) | 66.75 (1,228,200) | 45.38 (834,900) |
| Muse Spark Open | 2.87 (52,785) | 2.04 (37,605) | 17.21 (316,710) | 12.26 (225,630) | 57.38 (1,055,700) | 40.88 (752,100) |
| GPT OSS 120B (Fireworks) | 0.36 (6,624) | 0.26 (4,761) | 2.16 (39,744) | 1.55 (28,566) | 7.20 (132,480) | 5.17 (95,220) |
| GPT OSS 120B (Groq) | 0.69 (12,609) | n/a | 4.11 (75,652) | n/a | 13.71 (252,172) | n/a |

(500- and 3,000-answer no-cache columns are the per-answer no-cache cost × 500 or × 3,000; computed by script from the section 1 prices.)

### Inferences
- **The "cached" column is a best case and will not be reached at low volume.** 500 answers a month is about 17 a day; with a 5-minute cache lifetime almost every request is a cache miss, and on Claude a miss with caching enabled costs MORE than no caching (cache write = 1.25x input for 5 minutes, 2x for 1 hour). At 500 a month, budget at the "no cache" figure. At 10,000 a month (about 330 a day, concentrated in waking hours) a 1-hour cache would hit often; real cost lies between the two columns. On OpenAI, Gemini (implicit caching) and DeepSeek there is no write surcharge today, so caching is never worse there (Gemini 4 adds a 1.25x write charge from 12 January 2027).
- **Whether a 1,500-token system prompt is long enough to be cached was not verified.** Vendors set a minimum cacheable prefix length that differs by model. Needs verification on each vendor's prompt-caching page.
- **The token counts are the main uncertainty, not the prices.** The scenario fixes token counts, but the same Indonesian text yields different counts per tokenizer; Anthropic states its current tokenizer produces about 30% more tokens than its previous one. A fair comparison needs the real prompt counted with each vendor's token counter. If Claude counted 30% more tokens than a competitor for the same text, Sonnet 5.5 at "equal list price" to GPT-6.2 Sol would cost about 30% more per answer. This is an inference; no cross-vendor Indonesian token count was found.
- No sourced tokens-per-word figure for Indonesian was found. Indonesian has long affixed words (e.g. "memeriksakan", "pemeriksaan"), so more than one token per word is expected, but a number would be a guess; measure it on real portal text.
- Output tokens dominate at the frontier and mid tiers: for Sonnet 5.5 the 350 output tokens are $0.0035 of a $0.0103 answer (34%) although they are 9% of the tokens. Capping answer length is the cheapest lever. Models with "thinking"/reasoning bill the reasoning as output tokens, which can multiply the 350-token assumption several times; the table assumes no reasoning tokens.
- Conversation history grows each turn: turn 10 of a chat may carry several thousand history tokens instead of 800. Cost per conversation is not cost per answer × turns unless history is trimmed or summarized.
- At these volumes the model bill is small against other costs. Even the most expensive option at 10,000 answers (about Rp 7.6 million a month before tax) is modest; the decision should be driven by answer safety and data terms, with price as a tie-breaker. The weak point of this conclusion: it holds only while volume stays near the stated range and no web search or long reasoning is added.

### Gaps
- Tokens per Indonesian word for each tokenizer: no evidence found.
- Minimum cacheable prompt length per model: not read.
- Amazon Nova, Llama (via Groq enterprise) and SEA-LION could not be costed (no prices).

## 5. Extra per-use charges: search, images, minimums, rate limits, Indonesian tax

### Takeaway
Web search is the charge that can dwarf token cost: $10 per 1,000 searches at Anthropic and OpenAI, $14 per 1,000 at Google after a free allowance, i.e. about Rp 184 to Rp 258 per search, more than a whole answer on any mid-tier model. Indonesian VAT (PPN) adds an effective 11% on foreign digital services.

### Cited Findings
- Anthropic web search: "$10 USD per 1,000 searches, plus standard token costs for search-generated content"; search results count as input tokens in the current and later turns. Web fetch has no additional charge beyond tokens — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing) [High]
- OpenAI web search: $10.00 per 1,000 calls plus search content tokens at model rates; "web search preview" for non-reasoning models $25.00 per 1,000 calls with content tokens free — [OpenAI API pricing docs](https://developers.openai.com/api/docs/pricing) [High]
- Google Search grounding (Gemini 3 and newer): 5,000 free requests per month shared across models, then $14 per 1,000, with a 1,500 per day cap; Gemini 2.5 Flash-Lite: 1,500 requests per day free, then $35 per 1,000 grounded prompts — [Gemini API pricing](https://aistudio.google.com/docs/pricing) [High]
- xAI: the models page lists no price for Web Search or X Search — [xAI models and pricing](https://docs.grok.com/docs/models)
- Images: on Claude, images are billed as input tokens according to resolution (figures are on the vision page, not read) — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing). Gemini bills image input at the same per-token rate as text for the Flash and Flash-Lite models listed — [Gemini API pricing](https://aistudio.google.com/docs/pricing) [High for the statements; tokens per image not read]
- Anthropic: no free tier; minimum credit purchase $5; rate limits by usage tier (Start, Build, Scale); tool use adds a system prompt of 286 tokens on Opus 5.5, Sonnet 5.5 and Haiku 5.5 when any tool is supplied — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing) [High]
- SEA-LION API rate limit: 10 requests per minute per user — [SEA-LION API guide](https://docs.sea-lion.ai/guides/inferencing/api) [High]
- Indonesian PPN on foreign digital products (PMSE): nominal rate 12% on a tax base of 11/12 of the amount paid, so the effective burden is 11% — [DJP, Pajak Digital](https://www.pajak.go.id/pajakdigital) [Medium: from search summary of the DJP page, page itself not opened]
- PMK 49/2026 introduced a new collection system for VAT on cross-border digital transactions (SPP-TDLN), under which collection moves to appointed payment service providers; it sets no new tax and no new rate — [DDTC News](https://news.ddtc.co.id/berita/nasional/1821119/resmi-ppn-transaksi-digital-luar-negeri-dipungut-lewat-spp-tdln) [Low: secondary source, snippet only]
- Claude Platform on AWS / Microsoft Foundry bill pre-tax; the marketplace handles tax — [Claude pricing docs](https://platform.claude.com/docs/en/about-claude/pricing) [High]

### Inferences
- Add about 11% PPN to every figure in section 4 for a planning budget (e.g. Sonnet 5.5 at 10,000 answers: Rp 1,895,200 × 1.11 ≈ Rp 2,103,672 without caching). Whether a given vendor is a registered PMSE collector, and whether PPN is collected at checkout or through the payment provider, needs verification with a tax adviser; card foreign-exchange spread (commonly a few percent, not sourced) is extra.
- For a patient assistant, answering from the clinic's own approved content avoids search fees and also avoids unvetted web medical content; live web search is also the feature excluded from OpenAI's BAA coverage.
- One patient photo adds input tokens only (no separate fee on Claude or Gemini), but the count per image was not read; budget it by measuring with the token counter.

### Gaps
- Tokens (and therefore cost) per patient photo for each vendor: not read.
- Rate-limit numbers per tier for each vendor: not read.
- Which AI vendors are registered PMSE VAT collectors in Indonesia, and the full text of PMK 49/2026: not verified.
- xAI, Mistral, DeepSeek tool/search fees: not found on the pages read.
