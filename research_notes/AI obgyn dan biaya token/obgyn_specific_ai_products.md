# Obgyn / women's-health specific AI for patients: products, API availability, pricing, open models, evidence (state: 20 December 2026)

Confidence labels: [High] = read on the primary page; [Medium] = from a search-result summary of a named source, page not opened by me; [Low] = third-party or aggregator only. Searches were run 20 Dec 2026. "Not published" means I found no public price.

## 1. Which obgyn / women's-health specific patient-facing AI assistants exist, and can a third-party clinic integrate them (API, price)?

### Takeaway
I found no obgyn-specific patient AI that sells a public, self-serve, per-token API. Every product checked is either a closed consumer/member app (Flo, Maven, Oura, Natural Cycles), a non-profit programme run by its own organisation (Jacaranda PROMPTS), or an enterprise sale by quote (Hippocratic AI, Ada, Infermedica). The only per-unit price found is a second-hand figure of about USD 9-10 per agent-hour for Hippocratic AI.

### Cited Findings

**Flo Health ("Ask Flo") — patient, closed app**
- Databricks said (June 2025) it is fine-tuning LLMs for Flo's generative AI health assistant "Ask Flo" on Mosaic AI; this is Flo's own infrastructure, not an API for third parties. [Medium] — [Digital Health](https://www.digitalhealth.net/2025/06/flo-health-adopts-databricks-platform-to-power-analytics-and-ai)
- Flo and Google Health announced a multi-year partnership on 12 Oct 2026; from early 2027 users can sync Flo data with Google Health. No public API or clinic white-label was mentioned. [Medium] — [Flo newsroom](https://flo.health/newsroom/flo-health-and-google-health-join-forces-to-put-women-s-health-at-the-center-of-wearable-tracking-and-personalized-coaching); [Google blog](https://blog.google/products-and-platforms/products/google-health/commitment-womens-health-flo-health-partnership/)
- Flo's AI statement says personal data is never used to train third-party AI models and the AI supports, not replaces, health guidance. [Medium] — [Flo AI statement](https://flo.health/privacy-portal/ai-statement)
- API / B2B price: not published (none found).

**Maven Clinic (Maven Assistant / "Maeve", Maven Intelligence) — patient (employer/health-plan members), closed**
- Maven Intelligence, an AI orchestration layer, was introduced in March 2026 and rolled out to members. [Medium] — [Femtech Insider](https://femtechinsider.com/maven-clinic-introduces-maven-intelligence-an-ai-orchestration-layer-for-womens-and-family-health/)
- The genAI agent is reported as built on OpenAI and Google LLMs. [Medium, headline only; page returned 403 to me] — [Fierce Healthcare](https://www.fiercehealthcare.com/health-tech/maven-clinic-expands-ai-capabilities-generative-ai-openai-google)
- On 8 Dec 2026 Maven announced fertility capabilities for its assistant Maeve (ovulation tracking, fertility testing, treatment options) expected from January 2027; it gives education and care navigation and does not diagnose; NVIDIA NeMo Guardrails used for topic control. [Medium] — [Fortune](https://fortune.com/2026/12/08/maven-clinic-maeve-ai-fertility-assistant-hallucinations-doctors-kate-ryder/); [HIT Consultant](https://hitconsultant.net/2026/12/08/maven-clinic-raises-bar-fertility-maternity-care-ai-clinical-innovations/)
- Assistant started with 20% of active users and scaled to all users. [Medium] — [ZenML LLMOps database](https://www.zenml.io/llmops-database/scaling-an-ai-health-assistant-from-launch-to-production-at-scale)
- API for outside clinics: none found. Price: not published (Maven sells to employers and health plans).

**Jacaranda Health PROMPTS / UlizaMama (Kenya, Tanzania, Ghana, Nigeria languages) — patient, SMS, non-profit**
- Used by patients of public clinics in 24 Kenyan counties; about 15,000 questions a day; about 7% of messages flagged as potentially urgent and routed to a nurse. [Medium] — [NPR, 17 Sep 2026](https://www.npr.org/2026/09/17/nx-s1-5962840/artificial-intelligence-ai-chatbot-pregnancy-maternal-health)
- The current responder is a fine-tuned MedGemma 1.0 4B-it, with a separate intent classifier (trained on 162,000 messages, 219 message types) and an in-house auditor model. Languages: Kenyan and Tanzanian Swahili, English, Hausa, Twi. About 70% of generated replies reach the auditor's pass mark (>=10/12); passing replies average 4.85/5 medical accuracy. In the Tanzania pilot (live November 2025) all messages are still reviewed by human helpdesk staff. Full fine-tuning was "50% cheaper to train" than the earlier approach; no dollar figures. [High] — [Google HAI-DEF showcase](https://developers.google.com/health-ai-developer-foundations/showcase/jacaranda-health)
- Bahasa Indonesia: not listed. API for clinics: none found; price not published.

**Hippocratic AI — patient-facing voice agents sold to health systems (enterprise)**
- Third-party sites report about USD 9 per agent-hour of active patient conversation; clinician-built agents "usually USD 10 per hour". No official public rate card; pricing is through sales. One source reports a credit meter instead (Polaris 6: 1.5 credits/hour top tier, 0.25 lowest) with no verified USD conversion. [Low: all second-hand] — [eesel.ai](https://www.eesel.ai/blog/hippocratic-ai-pricing); [usagepricing.com](https://usagepricing.com/blueprint/hippocratic-ai); [AWS Marketplace listing](https://aws.amazon.com/marketplace/pp/prodview-gok3uoklc2efo)
- Postpartum mental health monitoring is among listed use cases. [Medium] — [NVIDIA customer story](https://www.nvidia.com/en-us/customer-stories/hippocratic-ai/)
- No obstetrics-specific price found. Bahasa Indonesia support: not found.

**Ada Health and Infermedica — general symptom assessment (not obgyn-specific), enterprise API**
- Infermedica: API pricing is custom, by quote from sales; a free trial is listed. [Medium] — [Infermedica developer FAQ](https://developer.infermedica.com/documentation/overview/faq/); [Capterra](https://www.capterra.com/p/167951/Infermedica-API/)
- Ada Health: no price information available in listings. [Low] — [SourceForge comparison](https://www.sourceforge.net/software/compare/Ada-Health-vs-Infermedica-API)

**Natural Cycles — patient, regulated algorithm, not a chatbot**
- FDA 510(k) clearance for a rebuilt "AI-powered" NC° fertility algorithm, reported 27 July 2026, the company's sixth clearance since 2018. This is a contraception/fertility algorithm, not a conversational assistant. [Medium] — [Contemporary OB/GYN](https://www.contemporaryobgyn.net/view/natural-cycles-receives-fda-clearance-for-ai-powered-fertility-algorithm)

**Oura (adjacent) — consumer wearable**
- Launched a women's health AI model on 24 Feb 2026, inside the in-app assistant Oura Advisor. Closed consumer product. [Medium] — [MobiHealthNews](https://www.mobihealthnews.com/news/oura-launches-womens-health-ai-model-powered-biometric-data)

**Other global-health maternal chatbots (patient-facing, not sold as APIs)**
- DawaMom (Zambia): multilingual RAG chatbot with medically validated advice, UNICEF Femtech Ventures post dated 11 Sep 2026. [Medium] — [UNICEF](https://www.unicef.org/innovation/blog/removing-barriers-womens-health)
- Zimbabwe WhatsApp prenatal chatbot, reported February 2026. [Medium] — [Gavi VaccinesWork](https://www.gavi.org/vaccineswork/zimbabwe-ai-midwife-making-pregnancy-safer-underserved-women)
- India research system: stage-aware triage + retrieval over maternal/newborn guidelines + LLM generation (arXiv, March 2026; a submission, not a product). [Medium] — [arXiv 2603.13168](https://arxiv.org/abs/2603.13168); related CMU note on a pre-generation safety triage layer — [CMU](https://www.cmu.edu/ai-sdm/research/research-highlights/maternal-health-chatbot.html)

**Indonesia**
- Halodoc: HILDA is its AI digital assistant (2025); AIDA (introduced 28 Aug 2025) is an AI Doctor Assistant for doctors. Halodoc states its consulting doctors are real licensed doctors, "bukan AI"; AI is assistive. Pregnancy service = "Chat Obgyn" with human doctors. [Medium] — [Katadata](https://katadata.co.id/info/69ef550aec587/halodoc-jawab-keraguan-soal-dokter-konsultasi-bukan-ai); [Halodoc AIDA](https://www.halodoc.com/artikel/halodoc-perkenalkan-aida-ai-doctor-assistant-untuk-memberdayakan-layanan-kesehatan-dan-dokter-indonesia); [Halodoc HILDA](https://www.halodoc.com/artikel/hilda-sistem-ai-halodoc-yang-bikin-akses-kesehatan-jadi-lebih-simpel)
- Halodoc Bidanku: AI support for midwives and mothers in rural Indonesia (article not opened). [Low] — [KrASIA](https://kr-asia.com/halodocs-bidanku-leverages-ai-to-empower-and-support-midwives-and-mothers-in-rural-indonesia)
- Alodokter: AI developed to support doctors in consultations, not replace them; chatbot "Alni" is for doctors. [Medium] — [Kontan](https://industri.kontan.co.id/news/alodokter-kembangkan-ai-untuk-bantu-dokter-dalam-konsultasi-medis)
- Prixa: B2B (insurers, corporations) AI symptom checker in Bahasa Indonesia, built on Kata.ai NLP/expert-system technology. Sources are 2020-2022; current status unverified, possibly outdated. Not obgyn-specific. Price not published. [Medium, old] — [TechCrunch 2021](https://techcrunch.com/2021/06/04/indonesian-healthcare-startup-prixa-raises-3m-led-by-mdi-and-tptf); [Kata.ai case study](https://kata.ai/case-studies/prixa)

### Inferences
- A clinic that wants an obgyn assistant inside its own portal cannot buy one of these off the shelf by the token. The realistic route is a general LLM API (priced per token by its vendor) plus the clinic's own obgyn content, triage rules and human review, which is the same architecture Jacaranda, Maven and the research systems describe (intent/triage layer → generation → audit or nurse escalation).
- The Hippocratic figure (about USD 9-10 per agent-hour) is the only unit price in this category and is unverified; it is a voice-agent price for US health systems, not comparable to per-token text pricing.
- No product found states Bahasa Indonesia support for a pregnancy-specific patient chatbot. Indonesian platforms position AI as an assistant to doctors, with human obgyn chat for patients.

### Gaps
- No search results at all (in my queries) for an AI assistant from: Clue, Ovia, Babyscripts, Penda Health / Mama's Hub, Nivi askNivi, Wysa maternal product, Docus API pricing, Glass Health (clinician tool), Delfina assistant, Pomelo Care AI, Marani, Oula, Teman Bumil, Hallobumil, Sehati TeleCTG, Kemenkes SATUSEHAT chatbot, Mayo obgyn pilots. Absence of results is not proof they have none; each needs a direct check of the vendor site. One aggregator mentions a "Clue Concierge" AI feature; unverified, do not cite as fact — [findailist](https://preview.findailist.com/tools/clue).
- Regulatory status (FDA/CE) of the chat assistants: none stated in what I read. Only Natural Cycles' algorithm has an FDA clearance on record here.
- Hippocratic AI official price and any Indonesian-language capability: not found.
- I could not open the NPR and Fierce Healthcare pages (timeout / 403); their facts are from search summaries.

## 2. Fine-tuned open LLMs specifically for obgyn / maternal health

### Takeaway
A few exist on Hugging Face, all small (4B-8B), African-language or English, and research-grade. The best known, UlizaLlama, is non-commercial (CC BY-NC-SA 4.0). None is in Bahasa Indonesia and none reports clinical validation on its card.

### Cited Findings
- Jacaranda/UlizaLlama3: base Meta-Llama-3-8B, 8B parameters, Swahili and English, licence CC BY-NC-SA 4.0, "research, social good and internal use"; commercial use requires contacting Jacaranda Health. Continual pre-training on about 11.3 GB of Swahili text, instruction tuning on 66,280 pairs (LoRA). No benchmark scores on the card. [High] — [Hugging Face](https://huggingface.co/Jacaranda/UlizaLlama3)
- Jacaranda/UlizaLlama (older): 7B, built on Jacaranda/kiswallama-pretrained (from Meta Llama 2), same CC BY-NC-SA 4.0 licence. [Medium] — [Hugging Face](https://huggingface.co/Jacaranda/UlizaLlama)
- NeurIPS 2025 demo: a deployed LLaMA3-based LLM serving over 12,000 daily maternal health queries in Kenya. [Medium] — [NeurIPS 2025](https://neurips.cc/virtual/2025/124945)
- Jacaranda's production model has since moved to fine-tuned MedGemma 1.0 4B-it; MedGemma is "an open model subject to the HAI-DEF Terms of Use" (google/medgemma-4b-it). Jacaranda's fine-tuned weights were not stated as released. [High] — [Google HAI-DEF showcase](https://developers.google.com/health-ai-developer-foundations/showcase/jacaranda-health)
- HelpMumHQ/MamaBot-Llama: base Llama 3.1 8B, English, card licence Apache-2.0, trained on a HelpMum maternal Q&A dataset (pregnancy to birth), 2024; not for diagnosis or treatment without professional supervision. [High] — [Hugging Face](https://huggingface.co/HelpMumHQ/MamaBot-Llama)
- Japhari/cds-maternal-4b: LoRA adapter on MedGemma 4B that extracts structured triage fields from maternal case narratives; inherits the base licence; research/prototyping, clinician review required. [Medium] — [Hugging Face](https://huggingface.co/Japhari/cds-maternal-4b)
- TonyLanes/natlas-mamii: QLoRA adapter on NCAIR1/N-ATLaS for maternal/newborn narratives; research prototype, not clinically validated. [Medium] — [Hugging Face](https://huggingface.co/TonyLanes/natlas-mamii)

### Inferences
- MamaBot-Llama's Apache-2.0 tag sits on a Llama 3.1 base, which carries Meta's own community licence; the effective terms need a legal check before any commercial use.
- Hosting any of these means the clinic pays for GPU hosting, not per token; no hosted pay-per-token endpoint for these models was found.
- For an Indonesian clinic these models add little: wrong language, no validation, and (for UlizaLlama) a non-commercial licence.

### Gaps
- No model named "OBGYN-LLM" or an Indonesian-language maternal fine-tune was found.
- No published accuracy benchmarks for UlizaLlama3 or MamaBot-Llama on their cards.

## 3. Published evidence (2023-2026) on accuracy and safety of LLM chatbots answering obgyn patient questions

### Takeaway
Based on articles retrieved from PubMed: general LLMs answer most obgyn patient FAQs acceptably (roughly 60-85% fully correct in several studies) and patients often rate them as clearer than doctors, but error and "unsafe" rates are not small (for example 27% unsafe in obstetric anaesthesia scenarios, 11.9% errors on medicines in pregnancy), and retrieval from guidelines measurably improves answers. Almost all studies grade text answers by experts; I found no randomized trial showing better pregnancy outcomes.

### Cited Findings (PubMed)
- Urogynecology, 203 patients, 6 questions: ChatGPT answers rated higher than a consultant's (total 76 [67-85] vs 72 [63-80], p<0.01) for understandability, helpfulness, reassurance. Acta Obstet Gynecol Scand, Aug 2026. [High] — [DOI](https://doi.org/10.1111/aogs.70085)
- Retrieval-augmented vs standard model for urogynecology queries: median QAMAI 22 vs 16 (p<0.01); clinicians preferred the retrieval-augmented model in 81% of responses. Int Urogynecol J, May 2026. [High] — [DOI](https://doi.org/10.1007/s00192-025-06446-x)
- Three LLMs vs ESHRE 2022 endometriosis guideline: "comparable but suboptimal reliability under free-tier access"; under official API access accuracy converged and reliability increased. Hum Reprod, Sep 2026. [High] — [DOI](https://doi.org/10.1093/humrep/deag116)
- Genetic counselling for gynecologic cancers: 33/40 (82.5%) correct and comprehensive, 6/40 correct but not comprehensive, 1/40 partially incorrect, 0 completely incorrect. Gynecol Oncol, Apr 2024. [High] — [DOI](https://doi.org/10.1016/j.ygyno.2024.04.006)
- Cervical cancer: 33/53 (62.3%) guideline-based questions fully accurate (GQS 5); reproducibility 93.2% (FAQs) and 88.7% (guideline questions). Int J Gynaecol Obstet, Feb 2025. [High] — [DOI](https://doi.org/10.1002/ijgo.15861)
- Urinary incontinence, 37 urogynecologists: accuracy mean 3.9/5 (71% favourable), safety 4/5 (74% favourable). Int J Gynaecol Obstet, Dec 2024. [High] — [DOI](https://doi.org/10.1002/ijgo.15751)
- Labor analgesia scenarios, 7 obstetric anaesthesiologists: ChatGPT-4 safe in 73% of responses, 27% deemed unsafe; no response unanimously judged safe. J Clin Anesth, Nov 2024. [High] — [DOI](https://doi.org/10.1016/j.jclinane.2024.111582)
- Medication use in pregnancy: 38.1% of answers comprehensive and correct, 11.9% contained errors. Ann Biomed Eng, Dec 2024. [High] — [DOI](https://doi.org/10.1007/s10439-024-03600-2)
- Maternal care guideline recommendations (several LLMs): GPT-3.5 physician-assessed accuracy 0.90; Claude 3.5 top faithfulness 0.78 under GPT-4o as judge. Biomedica, Dec 2025. [High] — [DOI](https://doi.org/10.7705/biomedica.7902)
- Reproductive health literacy: ChatGPT answers were at a higher reading grade, less accurate and less current than Google answer boxes. JMIR Form Res, Aug 2024. [High] — [DOI](https://doi.org/10.2196/59434)
- Endometriosis patient education, systematic review: only 3 studies included; LLMs gave accurate FAQ answers "with varying degrees of sufficiency". JMIR AI, Oct 2024. [High] — [DOI](https://doi.org/10.2196/64593)
- Isotretinoin patient questions (ChatGPT-3.5): the "pregnancy and contraception" section scored lowest for understandability/actionability; overall 4.4% completely incorrect, 32.2% mixed with outdated data. Indian Dermatol Online J, Jan 2026. [High] — [DOI](https://doi.org/10.4103/idoj.idoj_1243_24)
- Psoriatic arthritis study: ChatGPT accuracy "was lower for pregnancy/fertility" than other domains. Ann Rheum Dis, Jul 2026. [High] — [DOI](https://doi.org/10.1016/j.ard.2025.11.012)
- Willingness to pay (China, n=957, discrete choice): women preferred 100% accuracy, easy language and CN¥0/month; abstract reports willingness to pay an additional CN¥9.916 (attribute cut off in what I read). J Med Internet Res, Jun 2025. [High for the numbers shown] — [DOI](https://doi.org/10.2196/67303)
- Real-world safety design: Jacaranda routes about 7% of messages as urgent to nurses; only about 70% of model drafts pass its automatic audit. — [NPR](https://www.npr.org/2026/09/17/nx-s1-5962840/artificial-intelligence-ai-chatbot-pregnancy-maternal-health); [Google HAI-DEF](https://developers.google.com/health-ai-developer-foundations/showcase/jacaranda-health)

### Inferences
- The evidence supports education and navigation with guideline retrieval and human escalation, not unsupervised advice: medication-in-pregnancy and acute scenarios show the highest error rates, and pregnancy/contraception sections repeatedly score lowest.
- Many studies used ChatGPT-3.5 or GPT-4 (2023-2024 models); results may understate current models, but no study here proves that.
- None of these studies was in Bahasa Indonesia.

### Gaps
- I did not retrieve the specific studies on ACOG patient FAQs or prenatal counselling in AJOG / Obstetrics & Gynecology; they may exist but are not in the 20 abstracts I read (94 PubMed hits, 20 read). A paper "Performance of ChatGPT vs. HuggingChat on OB-GYN Topics" exists (PMC11015885) but I did not read it — [PMC](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11015885/).
- No randomized trial of an LLM chatbot with maternal or neonatal outcome endpoints was found; a second PubMed search for such trials returned only irrelevant articles.
- No peer-reviewed evaluation of Flo, Maven or Hippocratic assistants was found.
