# DropShelf Transactional Emails — MVP Set

Five emails via Resend, sent from `Mahmuda from DropShelf <hi@dropshelf.app>`. Real reply address read by the founder until volume warrants a switch.

Tone matches [microcopy.md](./microcopy.md): direct, friendly, terse. No "please," no "sorry," no celebratory adjectives. One CTA each.

All emails include a plain-text alternative and an unsubscribe link (transactional emails are not legally required to have one in many jurisdictions, but inclusion helps deliverability and trust).

---

## 1. Welcome (on install)

**Trigger**: Shopify webhook confirms install + plan picker completed + subscription approved (TRIAL state).

**Subject**: Welcome to DropShelf — your first Drop is ready

**Body** (HTML simplified):

> Hi {{first_name | "there"}},
>
> Thanks for installing DropShelf. Your account has **10 welcome credits** to try your first Drop — enough for a small test run.
>
> Most fashion brands save 4 hours on their next drop after one session with DropShelf. Run yours when you're ready.
>
> **[ Run your first Drop ]**
>
> Reply to this email if you hit a snag. I read every reply.
>
> — Mahmuda

**Why this shape**: gets them back to the app, explains the welcome credits, sets expectation of real founder access.

---

## 2. Drop Completed

**Trigger**: Drop state transitions to COMPLETED.

**Subject**: Your Drop is ready — {{photo_count}} photos in {{duration}}

**Body**:

> Your "{{drop_name}}" drop just finished.
>
> - **{{photo_count}} photos** bound to **{{variant_count}} variants** across **{{product_count}} Products**
> - **{{credits_used}} credits** used
> - **~{{hours_saved}} hours** of manual work saved
>
> Photos are now attached to your Products as drafts. Publish them in Shopify when you're ready.
>
> **[ View your Drop ]**
>
> — Mahmuda

**Why this shape**: delivers the wow moment async — the merchant can be away from the laptop and still feel the value.

---

## 3. Drop Needs Attention

**Trigger**: Drop has been in PROCESSING state with PENDING_REVIEW bindings for >24 hours without merchant interaction.

**Subject**: {{review_count}} photos in "{{drop_name}}" need your review

**Body**:

> Your "{{drop_name}}" drop has **{{review_count}} matches** waiting for review.
>
> Until they're resolved, those photos won't be attached to your Products in Shopify.
>
> Most reviews take under a minute.
>
> **[ Open Review Queue ]**
>
> — Mahmuda

**Why this shape**: clear stakes (photos aren't live yet) + low-friction promise (under a minute).

---

## 4. Trial Ending in 2 Days

**Trigger**: 2 days before `trialEndsAt`.

**Subject**: Your DropShelf trial ends Friday

**Body**:

> Your DropShelf trial ends in 2 days.
>
> When the trial converts, you'll be charged ${{plan_price}} and your **{{plan_credits}} credits** for the month unlock.
>
> If DropShelf isn't right for you, cancel from Shopify Admin before {{trial_end_date}} — no charge.
>
> If it is, you don't need to do anything. Your plan activates automatically.
>
> **[ Manage subscription ]**
>
> — Mahmuda

**Why this shape**: honest both-directions framing. No salesy guilt; respects the merchant's autonomy. Increases conversion *and* reduces post-conversion churn from surprise charges.

---

## 5. Credit Usage at 80%

**Trigger**: Daily ops job detects shop balance ≤ 20% of plan allotment.

**Subject**: You've used 80% of your DropShelf credits

**Body**:

> You've used **{{credits_used}} of {{plan_credits}}** credits this month on the {{plan_name}} plan.
>
> When you hit your limit, additional photos will be billed at **${{overage_rate}} per photo** via your Shopify subscription.
>
> Credits refresh on **{{period_end_date}}**.
>
> Heavy month? You can upgrade your plan for more credits and a lower per-photo rate.
>
> **[ Upgrade plan ]**
>
> — Mahmuda

**Why this shape**: pre-empts cost shock by stating exactly what overage will cost and when. Soft upgrade nudge framed as the merchant's option, not a sales push.

---

## Implementation notes

- All templates live in `app/lib/email/templates/` as TSX files using `@react-email/components` (works alongside Resend SDK).
- Sender, reply-to, and merge-field values flow through a single `sendEmail()` helper in `app/lib/email/index.ts`.
- Email send failures retry via the `ops` BullMQ queue, never block on send failure.
- Each email passes through a single `EmailLog` table row (id, shop_id, template, sent_at, opened_at, clicked_at) for diagnostic + future-deferred analytics.
- The 80% warning fires once per billing period per shop; suppressed if merchant has already upgraded.
- Welcome email is rate-limited to one per shop-install pair (prevents resend on reinstall edge cases).
