# Executive Summary: DropShelf AI
## The Automated "Drop-to-Shelf" Media Engine for Shopify Fashion Brands

---

### 1. Executive Overview

**DropShelf AI** is a native, embedded B2B Shopify application engineered exclusively for the apparel and fashion vertical. It solves a massive, highly repetitive backend operational bottleneck: the manual, highly fragmented process of transforming raw apparel product photographs into fully enriched, mapped, and published Shopify catalog variants during inventory drops.

By bridging the structural gap between **Generative Vision AI** and **Shopify’s GraphQL Variant Architecture**, DropShelf AI eliminates up to 90% of the administrative hours clothing brands spend managing new arrivals. Instead of manually editing backgrounds, altering filenames, writing individual alt-texts, and dragging images into corresponding color/size variant boxes, merchants execute a single multi-file drop zone dump. DropShelf AI manages the entire asset pipeline upstream and pushes the fully completed collection live in seconds.

### 2. The Core Problem: The "Operational Tax" on Fashion Drops

The fashion industry behaves fundamentally differently from standard e-commerce verticals. Rather than maintaining a static SKU library, fashion brands thrive on **"Drops"**—frequent, high-volume releases of new seasonal lines, limited capsule collections, and rapid colorway restocks. 

When a manufacturer delivers a physical inventory batch, the merchant is hit with a severe operational tax. The workflow for a modest 30-SKU line with 4 color variants looks like this today:

1. **The Visual Silo:** Photographers deliver hundreds of raw flat-lay, ghost mannequin, or on-model shots. 
2. **The Processing Disconnection:** Merchants manually load images into generic web tools (e.g., Photoroom, CleanPNG) to isolate garments or swap backgrounds.
3. **The Naming Nightmare:** Filenames are chaotic. Merchants must manually rename hundreds of files to conform to strict strings (e.g., `SKU_1002_Red_Front.jpg`) to prevent database parsing errors.
4. **The Manual Variant Match:** Inside the Shopify Product Admin page, the merchant must click into every single size and color permutation (e.g., Red/S, Red/M, Red/L) and manually drag-and-drop the correct image into the corresponding block. 
5. **The SEO Void:** Writing descriptive Image Alt-Text is critical for Google Images SEO, yet it is almost universally skipped due to the sheer exhaustion of manual entry, costing brands organic discovery traffic.

**Market Friction:** This administrative loop drains 4 to 6 hours of high-value founder or ecommerce manager time per drop. Current bulk-uploaders on the Shopify App Store are fragile and non-intelligent—if a merchant misplaces a single character in a file name, the entire automated ingestion chain breaks.

### 3. The Solution: DropShelf AI

DropShelf AI serves as an automated, intelligent administrative conduit between creative assets and store architecture. It lives natively inside the Shopify Admin Dashboard as an embedded application, creating a frictionless user experience.

```
[Raw Photos Dump] ──> [Background Stripping AI] ──> [Vision AI Color/Variant Match] ──> [SEO Alt-Text Gen] ──> [Direct GraphQL Variant Linkage]
```

#### The End-User Workflow:
* **Step 1: The Raw Dump:** The merchant drag-and-drops an entire unsorted, un-renamed folder of product photos directly into the native Shopify App interface.
* **Step 2: AI Visual Optimization:** DropShelf AI instantly routes images to a dedicated background-stripping engine, isolating the garments or standardizing the scene to the brand's preset background styling canvas.
* **Step 3: Intelligent Variant Association:** A custom Vision Language Model (VLM) evaluates the product images alongside the draft store catalog. It looks at the garment, identifies the specific color palette, matches it against variant criteria (e.g., identifying a "Sage Green Fleece" vs. "Olive Green Corduroy"), and binds the asset to the correct variant ID automatically.
* **Step 4: AI Alt-Text Enrichment:** The model generates rich, SEO-optimized descriptions capturing the item's cut, fabric behavior, and style attributes.
* **Step 5: Automated Native Sync:** The system packages the payload and dispatches a bulk mutation to Shopify’s CDN and GraphQL Admin API, updating the entire catalog in real-time.

### 4. Market Feasibility & Competitive Advantage

#### High Moat, Low Noise
While the Shopify App Store is highly saturated with frontend design plugins, cross-selling widgets, and post-purchase checkout tools, the **upstream media operational automation space** remains highly fragmented. Current utilities require rigid CSV sheets or archaic naming standards. DropShelf AI replaces data preparation entirely with intelligence, generating an engineering-driven moat rooted in visual-to-catalog contextual matching.

#### Readily Available Target Audience
Apparel and accessories constitute **over 25% of all stores on Shopify**, representing the platform’s single largest industry vertical. This ensures a massive, deeply concentrated, and easily reachable market. The customer base is easily segmented through Shopify-centric sub-communities, Facebook merchant circles, and indie fashion founder forums.

### 5. Technical Architecture Blueprint

DropShelf AI is built utilizing the high-performance **Shopify React Router 7 application template** as an embedded Shopify app. This approach enables deep integration with Shopify’s native design language (Polaris) and immediate compatibility with native infrastructure.

* **Frontend:** Built with React Router 7 and Shopify Polaris components. Features an intuitive asset drop-zone and a multi-stage status tracker.
* **Backend:** Node.js/TypeScript execution layer running on low-latency serverless instances.
* **Storage Matrix:** Employs an ultra-fast temporary buffer (via Cloudflare R2 for zero egress fees) during visual manipulation phases. Once visual matching completes, image assets are immediately offloaded to Shopify’s native CDN via GraphQL streams, dropping long-term hosting infrastructure costs to zero.
* **The AI Inference Pipeline:** * **Visual Optimization:** Powered via Photoroom API or dedicated Stable Diffusion pipelines for high-precision background removal.
  * **Contextual Analysis & Mapping:** Handled by a dual-model routing architecture. The Minimum Viable Product (MVP) deploys **OpenAI GPT-4o-mini** to leverage its strict *Structured Outputs* feature, ensuring guaranteed JSON payloads that match the app's backend schema without parsing failures. Scale phases will implement **Google Gemini 1.5 Flash / Gemini 2.5 Flash** for high-volume passes to drop visual token processing costs by up to 70%.

    > **Superseded by [ADR 0003](docs/adr/0003-gemini-flash-as-primary-vlm.md) (2026-05-17).** The staged "GPT-4o-mini MVP → Gemini later" plan above was reversed: **`gemini-2.5-flash` is the primary VLM from day one**, with GPT-4o-mini as an outage-only circuit-breaker fallback. The safety gate uses `gemini-2.5-flash-lite`. Gemini 1.5 Flash is legacy and not used. This summary is retained as a historical strategy record.

### 6. Sustainable Unit Economics & Credit-Based Pricing Model

To defend gross margins against the "multi-angle photography" trap (where merchants upload numerous angles per individual garment variant), DropShelf AI bypasses standard flat variant-count pricing in favor of a hybrid **Credit-Based Value Model** paired with a highly profitable **Metered Overage Architecture**.

#### Cost Basis Analysis (Per Image Processed):
* Background Removal / Object Isolation API: ~$0.020
* Vision LLM Ingestion (Tokens + Context Schema): ~$0.002
* Ephemeral Data Storage & Database Overhead: ~$0.003
* **Total Variable Cost Base per Image: ~$0.025**

#### Subscription Tiers & Pay-As-You-Go Overage Tiers:

1. **Starter Plan — $49 / month**
   * Includes **500 AI Image Credits** per month (Implicitly ~$0.10 per image).
   * Capable of mapping up to 150 unique product variants.
   * **Overage Rate:** **$0.15** per extra image processed.
   * *Max Infrastructure Cost to Platform (on base):* $12.50
   * *Minimum Base Target Gross Margin:* **74.5%**

2. **Growth Plan — $129 / month**
   * Includes **2,000 AI Image Credits** per month (Implicitly ~$0.065 per image).
   * Capable of mapping up to 600 unique product variants.
   * Priority processing queue + Automated SEO Alt-Text modules.
   * **Overage Rate:** **$0.09** per extra image processed.
   * *Max Infrastructure Cost to Platform (on base):* $50.00
   * *Minimum Base Target Gross Margin:* **61.2%**

3. **Scale Plan — $249 / month**
   * Includes **5,000 AI Image Credits** per month (Implicitly ~$0.05 per image).
   * Custom watermark layers and multi-angle variant mapping consistency templates.
   * **Overage Rate:** **$0.07** per extra image processed.
   * *Max Infrastructure Cost to Platform (on base):* $125.00
   * *Minimum Base Target Gross Margin:* **50.0%**

#### Rationale for Metered Overages:
* **Elimination of Drop-Day Friction:** Prevents app freezes or forced blockades mid-drop if a merchant accidentally crosses their threshold, preserving an uninterrupted user workflow.
* **Capturing Seasonal Revenue Spikes:** Safely monetizes high-volume periods (e.g., Q4 Black Friday drops) where small stores process outsized batches without forcing them into a permanent higher recurring tier.
* **Shopify UsageCharge API Integration:** Leverages Shopify's native billing system (`AppUsageRecord`), automatically adding overages directly to the unified merchant bill under pre-approved customer caps.
* **Unused Inventory Float:** Historical SaaS data confirms that approximately 70% of subscribed users do not exhaust their full monthly allotment, consistently boosting the platform's actual blended gross margins above **80%**.

### 7. Strategic Execution Roadmap

* **Phase 1: Alpha Development & UI Rigging (Weeks 1-4):** Establish the React Router 7 framework, embed the app environment inside a Shopify test partner store, and lay down the basic GraphQL file injection endpoints.
* **Phase 2: Core Vision Fine-Tuning (Weeks 5-8):** Construct the OpenAI/Gemini/Gwen/Deepseek JSON-enforced prompting mechanics. Run stress tests against real-world fashion lookbooks featuring highly reflective materials, complex patterns, and subtle color tone variations (e.g., distinguishing cream, ivory, and off-white).
* **Phase 3: Closed Beta Launch & Forum Seed (Weeks 9-12):** Roll out an invitation-only beta to 20 boutique fashion founders sourced directly from specialized Facebook and Reddit ecommerce groups. Refine UI friction points based on real drops.
* **Phase 4: Public Shopify App Store Deployment (Month 4+):** Launch on the public marketplace optimized for key commercial search tags (*"Bulk Variant Upload"*, *"AI Variant Images"*, *"Fashion Drop Manager"*), utilizing the native Shopify Billing API for instant, low-friction global monetization.