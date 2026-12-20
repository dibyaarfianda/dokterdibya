# Medical-domain LLMs for a clinic patient portal: availability, license, price per token, hosting cost (state: 20 December 2026)

All prices in USD. "Seen" = date the page was read by this researcher (20 Dec 2026) unless stated. Confidence labels: [High] = read on the primary/official page; [Medium] = search-result summary of a primary page, or a single secondary source; [Low] = third-party aggregator or conflicting sources.

## 1. Which medical LLMs exist and are obtainable now (status, access, license)

### Takeaway
The only actively maintained, openly downloadable medical LLM family from a major vendor is Google MedGemma (MedGemma 2 released 3 Dec 2026; weights on Hugging Face and Vertex Model Garden, self-host only, no serverless per-token API found). Hosted medical-tuned APIs have been shrinking: Writer's Palmyra-Med is on Writer's deprecated list (deprecation date 13 Jul 2026) and Google MedLM is reported as shut down on 29 Sep 2025; OpenAI and Anthropic "for Healthcare" offerings are packaging around general frontier models, not separate medical models.

### Cited Findings

**Google MedGemma (open weights, self-host)**
- [High] Versions listed on the official page: MedGemma 2 (built on Gemma 4) in two variants, "26B MoE" (16-bit, "single 80 GB+ GPU", for servers/private cloud/VPC) and "E4B" (single 24 GB GPU or 24 GB+ MacBook Pro; also a 4-bit LiteRT-LM on-device build for 12 GB+ phones); MedGemma 1.5 (Gemma 3, 4B multimodal); MedGemma 1 (Gemma 3; 4B multimodal and 27B text-only / multimodal). — [Google HAI-DEF MedGemma page](https://developers.google.com/health-ai-developer-foundations/medgemma)
- [High] MedGemma 2 initial release date: Dec 3, 2026. 26B MoE has ~25.2B total parameters, ~3.8B active per token (8 of 128 experts + 1 shared); context described as up to 256K, validated to 128K. E4B: ~8B total, ~4.5B effective parameters. — [HF model card google/medgemma-2-26b-a4b-it](https://huggingface.co/google/medgemma-2-26b-a4b-it)
- [High] Access: gated Hugging Face repos (google/medgemma-2-26b-a4b-it, google/medgemma-2-e4b-it), Google Cloud Model Garden (deploy in own VPC as online endpoint or batch), Transformers/vLLM/SGLang, quantized builds for llama.cpp/Ollama/LM Studio. Hugging Face Inference Providers (serverless): "not deployed" (pending request). — [HF model card](https://huggingface.co/google/medgemma-2-26b-a4b-it); [Google MedGemma page](https://developers.google.com/health-ai-developer-foundations/medgemma)
- [High] License: "Health AI Developer Foundations terms of use" (not Apache/Gemma license). Page says "You're free to pursue any use case, as long as it adheres to the Health AI Developer Foundations terms of use." and "MedGemma isn't clinical-grade and requires further adaptation." — [Google MedGemma page](https://developers.google.com/health-ai-developer-foundations/medgemma)
- [High] Model card limitation: outputs "are not intended to directly inform clinical diagnosis, patient management decisions, treatment recommendations"; outputs "should be considered preliminary and require independent verification, clinical correlation". The card does not address patient-facing use explicitly. — [HF model card](https://huggingface.co/google/medgemma-2-26b-a4b-it)
- [High] HAI-DEF Terms (last modified November 15, 2024): Clinical Use is defined as "any use in diagnosis or treatment of patients"; it is not banned, but section 3.1(3): "You must, when applicable, seek Health Regulatory Authorization from the relevant Health Regulatory Authority."; section 3.2 bars any use "that could cause a Health Regulatory Authority to deem Google to be a 'manufacturer' of a medical device" and uses in the separate Prohibited Use Policy; section 4.3: Google "WILL NOT BE DEEMED TO BE FURNISHING ANY MEDICAL ADVICE OR HEALTH CARE SERVICES". Commercial use is not addressed as a separate clause (use allowed "only in accordance with the terms of this Agreement"). — [HAI-DEF Terms of Use](https://developers.google.com/health-ai-developer-foundations/terms)

**Google MedLM / Med-PaLM 2**
- [Medium] MedLM (MedLM-medium, MedLM-large; Med-PaLM 2 is one of the models behind it) was only offered to "a limited group of customers" (GA in US, Brazil, Singapore; preview elsewhere). — [MedLM overview, Google Cloud docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/medlm/overview)
- [Low] A Google Cloud Community reply states MedLM is deprecated and "Access to MedLM will no longer be available on or after September 29, 2025." This is a forum answer, not an official notice. — [Google Cloud Community thread](https://www.googlecloudcommunity.com/gc/AI-ML/Using-MedLM-with-google-genai-lib/m-p/910126)
- [High] The current Vertex AI generative AI deprecations page (as read 20 Dec 2026) does not list MedLM or Med-PaLM 2 at all (its only row is the Vertex SDK generative module). — [Vertex AI deprecations](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/deprecations)

**Writer Palmyra-Med**
- [High] Writer's developer pricing page lists Palmyra Med under "deprecated models": deprecation date 2026-07-13, $5.00 input / $12.00 output per 1M tokens. Writer's current base models are Palmyra X6 ($2.00 / $8.00), with X5 and X4 deprecated 2026-12-14. Page "last updated 12/17/26". — [Writer pricing](https://dev.writer.com/home/pricing.md)
- [High] The former product URL writer.com/llms/palmyra-med now shows Palmyra X6 content with no healthcare or clinical statements. — [writer.com/llms/palmyra-med](https://writer.com/llms/palmyra-med)
- [Low] AWS Marketplace listings for Palmyra-Med appeared in search results; whether they are still purchasable was not checked. — [AWS Marketplace listing](https://aws.amazon.com/marketplace/pp/prodview-qwwrqvgyxvgx6)

**OpenAI and Anthropic healthcare offerings (general models, healthcare packaging)**
- [Medium] OpenAI: ChatGPT Health (consumer, announced 7 Jan 2026; connects medical records/wellness apps; waitlist) and OpenAI for Healthcare (8 Jan 2026; ChatGPT for Healthcare plus a HIPAA-configured API; reported as powered by GPT-5 models; early users AdventHealth, HCA, Boston Children's, Cedars-Sinai, Stanford Medicine Children's). — [OpenAI for Healthcare](https://openai.com/index/openai-for-healthcare/); [Axios 8 Jan 2026](https://www.axios.com/2026/01/08/openai-chatgpt-doctors-patients-health-tab); [InfoQ](https://www.infoq.com/news/2026/01/openai-anthropic-healthcare)
- [Medium] Anthropic: Claude for Healthcare (announced days after OpenAI, Jan 2026) relies on connectors to third-party medical databases and agent skills; aimed at providers, payers and patients; customers named include Banner Health, Sanofi, Novo Nordisk, Heidi Health, Elation Health, Viz.ai. Both companies say health data is not used for training. — [MedCity News Jan 2026](https://medcitynews.com/2026/01/anthropic-openai-healthcare/); [The Batch](https://www.deeplearning.ai/the-batch/openai-and-anthropic-release-new-chatbots-targeting-medical-and-wellness-markets)

**John Snow Labs (commercial medical LLMs, AWS Marketplace)**
- [Medium] Sold as AWS Marketplace/SageMaker listings (Medical LLM 8B, 14B, Small, Medium, Medical DM Nano, medical chatbot). Billing is per host hour plus AWS infrastructure; one listing: $0.07 per processor per hour server usage plus $0.099 per processor per minute model usage; the Healthcare NLP listing shows $47.52 per hour on an m5.2xlarge; medical chatbot custom pricing via sales. No per-token price. — [AWS Marketplace JSL listing](https://aws.amazon.com/marketplace/pp/prodview-ovet6oghosncq); [AWS Marketplace JSL Healthcare NLP](https://aws.amazon.com/marketplace/pp/prodview-kpac4xtqkxuqu)

**Hippocratic AI Polaris**
- [Medium] Not a self-service API: AWS Marketplace listing for Polaris 5.0 says pricing is "based on the duration and terms of your contract with the vendor"; no public price. — [AWS Marketplace Hippocratic AI](https://aws.amazon.com/marketplace/pp/prodview-gok3uoklc2efo)

**Open research medical models (OpenBioLLM, Meditron, BioMistral, PMC-LLaMA, Aloe)**
- [Medium] Llama3-OpenBioLLM-70B (Saama AI Labs, Ankit Pal): fine-tune of Meta-Llama-3-70B-Instruct, license = Meta Llama license (inherited). — [HF mirror of Llama3-OpenBioLLM-70B card](https://huggingface.co/Iambackup/Llama3-OpenBioLLM-70B)
- [Medium] A 2024 comparison table classifies Meditron-70B as inheriting the Llama 2 license, Meditron-3 as inheriting Llama 3.1, BioMistral as permissive open, and PMC-LLaMA and Aloe Beta as research-only. The same paper ("Medical Adaptation of Large Language and Vision-Language Models: Are We Making Progress?") is the source of the classification. — [arXiv 2411.04118](https://arxiv.org/pdf/2411.04118)
- [Low] BioMistral-7B: Apache-2.0, with a model-card advisory that it is a research tool and not for production clinical use (claim from a third-party page, not verified on the official card). — [dev.co BioMistral page](https://dev.co/ai/llms/biomistral-7b)

**Indonesian-language LLMs**
- [Medium] Sahabat-AI (GoTo Group + Indosat Ooredoo Hutchison; e.g. gemma-2-9b-cpt-sahabatai-instruct, available on NVIDIA build) reports results on SEA-HELM and IndoMMLU (general benchmarks), not medical ones. Indosat named AI healthcare services as a planned application. — [NVIDIA build model card](https://build.nvidia.com/gotocompany/gemma-2-9b-cpt-sahabatai-instruct/modelcard); [NVIDIA blog](https://blogs.nvidia.com/blog/indonesia-tech-leaders-sovereign-ai)
- [Low] A community Hugging Face model "Kesehatan-7B-v0.1" (Obrolin) is described as trained on Indonesian health datasets; no evaluation checked. — [HF Obrolin/Kesehatan-7B-v0.1](https://huggingface.co/Obrolin/Kesehatan-7B-v0.1/blob/refs%2Fpr%2F1/README.md?code=true)

### Inferences
- For a small clinic, "medical-specialized model with a pay-per-token API" is effectively an empty category in December 2026: the one clear example with a published per-token price (Palmyra-Med, $5/$12) is deprecated, and MedLM was restricted and is reported closed. The realistic choices are (a) a general frontier model through its normal API, or (b) self-hosting MedGemma.
- MedGemma's terms do not forbid clinical or commercial use outright, but they shift regulatory duty to the developer ("seek Health Regulatory Authorization ... when applicable") and the model card says outputs are not intended to directly inform diagnosis or treatment. A patient-facing obgyn assistant built on it would be the clinic's own product and responsibility. Which Indonesian regulation applies is outside this note's scope (needs verification).
- Models inheriting Llama licenses (OpenBioLLM, Meditron) are commercially usable under Meta's terms, but their authors' cards carry research-use advisories; none is offered as a supported clinical product.

### Gaps
- Not researched within the call budget (no source read): Google AMIE current status; Microsoft Dragon Copilot and MAI-DxO availability/pricing; Amazon Bedrock medical models and HealthScribe pricing; Me-LLaMA license; Baichuan / HuatuoGPT; Aloe (BSC) current license; SEA-LION, Komodo, Cendol medical tuning. No claim is made about these.
- Official Google notice for the MedLM shutdown date was not found; only a community post gives 29 Sep 2025, and Google's MedLM overview page still reads as current.
- The HAI-DEF Prohibited Use Policy text itself was not read.
- Whether MedGemma 2 on Vertex Model Garden has any serverless (per-token) option was not confirmed; the official page describes VPC endpoints and batch jobs only.

## 2. Price per 1M tokens (API) and realistic self-hosting cost

### Takeaway
No medical-specialized model with a live, published per-token price was found; the last one (Palmyra-Med) was $5.00 in / $12.00 out per 1M tokens and is deprecated. Self-hosting MedGemma means paying per GPU hour whether or not patients are chatting: about $0.80/h (24 GB L4) for the E4B variant or $2.50/h (80 GB A100) for the 26B variant on Hugging Face Inference Endpoints, i.e. roughly $576 or $1,800 per month if always on.

### Cited Findings
- [High] Palmyra Med: $5.00 input / $12.00 output per 1M tokens, deprecated 2026-07-13 (seen 20 Dec 2026). — [Writer pricing](https://dev.writer.com/home/pricing.md)
- [High] Hugging Face Inference Endpoints GPU prices (seen 20 Dec 2026): T4 16 GB $0.50/h ($360/mo); L4 24 GB $0.80/h ($576/mo); L40S 48 GB $1.80/h ($1,296/mo); A100 80 GB $2.50/h ($1,800/mo); RTX PRO 6000 96 GB $2.75/h ($1,980/mo); H200 141 GB $5.00/h ($3,600/mo). — [Hugging Face pricing](https://huggingface.co/pricing)
- [High] MedGemma 2 hardware guidance: 26B MoE "single 80 GB+ GPU"; E4B "single 24 GB GPU". — [Google MedGemma page](https://developers.google.com/health-ai-developer-foundations/medgemma)
- [High] For reference only (Writer's resale rates for third-party general models, "subject to change", last updated 12/17/26; these are Writer's prices, not the vendors' own list prices): Claude Haiku 5.5 $0.10 / $0.50; Claude Sonnet 5.5 $2.00 / $10.00; Claude Opus 5.5 $4.00 / $20.00; Gemini 3.8 Flash $0.75 / $3.75; Gemini 3.5 Flash Lite $0.30 / $2.50; GPT-6 Luna $0.10 / $0.50; GPT-6.1 Terra $1.00 / $5.00; GPT-6.2 Sol $2.00 / $10.00. — [Writer pricing](https://dev.writer.com/home/pricing.md)
- [Medium] Vertex AI lists Gemini 3.8 Flash at an introductory $0.75 / $3.75 per 1M tokens through December 31, 2026, then $1.50 / $7.50 from January 1, 2027. — [Vertex AI generative AI pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing)
- [Medium] John Snow Labs and Hippocratic AI publish no per-token price (per-host-hour marketplace billing and contract pricing respectively). — [AWS Marketplace JSL](https://aws.amazon.com/marketplace/pp/prodview-ovet6oghosncq); [AWS Marketplace Hippocratic AI](https://aws.amazon.com/marketplace/pp/prodview-gok3uoklc2efo)

### Inferences
- Cost per 1M tokens when self-hosting = GPU $/h ÷ (tokens per second × 3,600) × 1,000,000. No published tokens/second figure for MedGemma 2 was found, so the throughput values below are ASSUMPTIONS for illustration, not measurements:
  - 26B MoE on A100 80 GB at $2.50/h: at an assumed 50 tok/s (one conversation at a time) ≈ $13.9 per 1M output tokens; at an assumed 500 tok/s aggregate (many concurrent requests batched by vLLM) ≈ $1.39 per 1M.
  - E4B on L4 24 GB at $0.80/h: at an assumed 50 tok/s ≈ $4.4 per 1M; at an assumed 300 tok/s aggregate ≈ $0.74 per 1M.
  - These figures only hold when the GPU is busy. A small clinic portal is idle most of the day, so the real cost is the fixed monthly bill ($576 to $1,800) divided by the few tokens actually served, which can be far above any frontier API price. Scale-to-zero reduces the bill but adds cold-start delays of model loading (duration not measured here).
- On the figures above, a general small model through an API (order of $0.10 to $0.75 per 1M input tokens) is cheaper than self-hosting MedGemma at clinic-scale volume. Confidence: Medium (depends on the unmeasured throughput and on actual traffic).

### Gaps
- Vertex AI Model Garden per-hour GPU price for a MedGemma 2 endpoint, and RunPod prices, were not read.
- No measured tokens/second for MedGemma 2 (either variant) on any GPU was found.
- Vendors' own list prices for Claude, GPT and Gemini models were not read on the vendors' pricing pages (only Writer's resale table and one Vertex snippet); they need live verification before budgeting.
- Per-token prices on Together, Fireworks, NVIDIA NIM or Bedrock for any medical model: not checked; none surfaced in searches.

## 3. Benchmarks: do specialized medical models still beat frontier general models in 2026? Obgyn-specific results

### Takeaway
On published 2026 evidence, frontier general reasoning models lead medical benchmarks; medical fine-tuning helps a model beat its own same-size base model (MedGemma 2 4B: MedQA 82.3 vs 74.0 for Gemma 4 E4B), but does not put it above the top general models. Obgyn-specific evaluations exist, are small and heterogeneous, and also show general frontier models on top.

### Cited Findings
- [High] MedGemma 2 model card, text benchmarks (4B variant only; no text-QA table for 26B): MedQA (4-option) 82.3 vs MedGemma 1.5 4B 69.1 vs Gemma 4 E4B 74.0; MedMCQA 63.8 / 59.8 / 62.6; PubMedQA 78.6 / 67.6 / 73.0; MMLU Med 81.6 / 69.6 / 79.0; AfriMed-QA 68.3 (vs 66.9 Gemma 4 E4B); MedCaseReasoning 23.2 (vs 20.7). 26B MoE vs Gemma 4 26B: MedAgentBench 86.3 vs 81.3; MedCalc-Bench Verified 72.8 vs 66.2; Grounded Clinical QA (internal) 95.6 vs 90.8. Evaluations "included primarily English language prompts". — [HF model card google/medgemma-2-26b-a4b-it](https://huggingface.co/google/medgemma-2-26b-a4b-it)
- [High] Medmarks (arXiv, 2 May 2026; 61 models, 71 configurations, 30 benchmarks): frontier reasoning models (Gemini 3 Pro Preview, GPT-5.1, GPT-5.2) achieved the highest performance; medically fine-tuned models outperform their generalist counterparts; most frontier proprietary models are more token-efficient than open-weight ones. — [arXiv 2605.01417](https://arxiv.org/abs/2605.01417)
- [High] "From Small to Large" (arXiv, 30 Oct 2026; 14 models from six providers plus two open-weight models; 3,076 questions from MedQA-USMLE, MedMCQA, PubMedQA, MedBullets): with answer choices withheld, mean accuracy falls from 82.3% to 50.9%, and "the two largest drops are for the medically specialised models"; smaller models trail larger ones by 8.7 percentage points; the strongest models reconstruct about one question in four from the answer choices alone (contamination signal). — [arXiv 2611.00460](https://arxiv.org/abs/2611.00460)
- [Medium] Same paper, per search summary: MedGemma 27B achieved 84.7% overall and the two MedGemma models "perform competitively with general-purpose models"; confidence intervals did not separate top models. (Abstract page did not show these numbers; from search snippet of the PDF.) — [arXiv 2611.00460 PDF](https://arxiv.org/pdf/2611.00460)
- [Medium] Nature Medicine study as reported by TechTarget: three general frontier LLMs beat two clinical tools (OpenEvidence, UpToDate Expert AI) on 500 MedQA-style questions, 91.7% vs 74.8% (P=0.023); reviewers noted possible training-data exposure bias in favour of frontier models. — [TechTarget](https://www.techtarget.com/healthtechanalytics/news/366644497/General-purpose-AI-beats-out-specialized-clinical-AI-in-some-assessments)
- [Medium] Obgyn: "A Women's Health Benchmark for Large Language Models" (arXiv Dec 2025; obstetrics and gynecology plus four other specialties): best overall GPT-5, followed by Gemini 3 Pro, which was best in obstetrics and gynecology; "No model demonstrated consistently high performance throughout all specialties, error types and query types." — [arXiv 2512.17028](https://arxiv.org/html/2512.17028v1)
- [Medium] Obgyn: WHBench (arXiv 2604.00024) evaluated GPT-5.4, Claude Opus 4.6, Gemini 3 Flash Preview and others in March 2026 with expert validation; figures not extracted. — [arXiv 2604.00024](https://arxiv.org/pdf/2604.00024)
- [Low] Obgyn (older models, preprint): on 300 PROLOG-based board-style questions Claude 3.5 scored 76%, ChatGPT-4 70%, Llama 3.1 67%, overlapping national CREOG averages. — [Research Square rs-11790477](https://www.researchsquare.com/article/rs-11790477)
- [Low] Obgyn: on publicly released Turkish subspecialty obgyn exam questions three LLMs exceeded 90% in each round, Claude highest; authors caution about training-data inclusion. — [Thieme abstract](https://www.thieme-connect.com/products/ejournals/abstract/10.1055/a-2818-1611)

### Inferences
- Medical fine-tuning is now mainly a way to make a small, private, self-hosted model better than its base, not a way to exceed frontier general models. [Medium confidence: two 2026 arXiv suites agree; neither was read in full.]
- Multiple-choice scores overstate real ability for all models, and more so for the medically specialised ones (largest drop when choices are withheld). Exam-style accuracy says little about safe patient-facing advice. [Medium]
- No published obgyn benchmark result was found for any medical-specialized model (MedGemma, Palmyra-Med, OpenBioLLM etc.); the obgyn studies found test general models only.

### Gaps
- MedQA scores for the current top frontier models (late 2026) on the vendors' own cards were not retrieved; the 91.7% figure is for unnamed "three general-purpose frontier LLMs" via a news report.
- MedGemma 2 26B text-QA scores (MedQA etc.) are not on its model card.
- Per-specialty obgyn accuracy numbers from the Women's Health Benchmark and WHBench were not extracted.

## 4. Bahasa Indonesia capability of medical models

### Takeaway
No evidence was found that any medical-specialized LLM has been evaluated in Bahasa Indonesia; MedGemma 2's own card says its evaluations were primarily English. The Indonesian-focused LLMs found (Sahabat-AI) have no medical evaluation, and the only Indonesian medical-exam study found is a 30-question orthopaedics pilot on general chatbots.

### Cited Findings
- [High] MedGemma 2 model card lists no supported languages and notes evaluations "included primarily English language prompts". — [HF model card](https://huggingface.co/google/medgemma-2-26b-a4b-it)
- [Medium] UKMPPD pilot (Universitas Indonesia journal, tested Aug to Sep 2024): nine AI chat models on 30 orthopaedic UKMPPD multiple-choice questions, five runs each; Gemini highest (89 ± 2.79%), GPT Mini lowest (66 ± 3.33%). Old models, one subject, tiny sample. — [eJKI article](https://ejki.fk.ui.ac.id/index.php/journal/article/download/1229/231/6434)
- [Medium] IndoRad-VQA preprint (Indonesian adaptation of VQA-RAD, seven open VLMs incl. SEA-LION variants): authors state no dedicated Indonesian radiology VQA benchmark existed; every model drops noticeably from English to Indonesian; SEA-LION variants scored higher than general open models in Indonesian (partial table seen only). — [arXiv 2606.03693](https://arxiv.org/html/2606.03693)
- [Medium] Sahabat-AI model cards report SEA-HELM and IndoMMLU (general), no medical benchmark. — [NVIDIA build model card](https://build.nvidia.com/gotocompany/gemma-2-9b-cpt-sahabatai-instruct/modelcard)
- [Low] General (non-medical) Indonesian-vs-English gap on a preference task: Gemini 2.5 Pro 73.90% Indonesian vs 74.34% English; GPT-4.1 63.45% vs 69.84%. — [IndoPref, arXiv 2507.22159](https://arxiv.org/html/2507.22159v2)

### Inferences
- Any medical LLM put in front of Indonesian-speaking obgyn patients would be running outside its published evaluation envelope; the clinic would have to test it itself in Bahasa Indonesia. [High confidence that no published evidence exists among the sources searched; absence of evidence, not proof of poor performance.]
- General frontier models show a smaller Indonesian gap in the one general data point found (Gemini 2.5 Pro near parity) than open models do in the radiology VQA study; this supports, weakly, preferring a frontier general model for Indonesian text. [Low]

### Gaps
- No Indonesian-language text medical QA benchmark covering obstetrics/gynecology was found.
- No Bahasa Indonesia evaluation of MedGemma (any version), OpenBioLLM, Meditron or Palmyra-Med was found.
- SEA-LION, Komodo and Cendol model cards were not read; no claim about medical tuning.
