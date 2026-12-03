# Supplier register: Sikhi University

First version, 3 December 2026, from the code at HEAD 97cca40. Review each quarter with the sikhi.io `access-review.md`. "Unknown" means it could not be told from the code. Agreement status for suppliers shared with sikhi.io is recorded in the sikhi.io `suppliers.md`. Not legal advice.

| Supplier | Used for | Data it receives | Level | Evidence | Agreement |
|---|---|---|---|---|---|
| Cloudflare | Workers, D1, R2, KV, Workers AI (translation), Workers Logs (100% sampling), Web Analytics if switched on, DNS, CDN | Everything | Sensitive | `wrangler.toml`, `translate.js:42, 48`, `build-csp.mjs:61-68` | The `wrangler.toml` comment (lines 6-12) says the Worker moved on 3 September 2026 to the account "that also runs sikhi.io and punjabiuni". Self-serve DPA; owner to confirm acceptance in his own name |
| Resend | Codes, welcome, certificates, notification emails **with message text**, moderation notices, contact forwarding, security alerts | Email, name, notification text, messages | Personal, possibly sensitive | `_notify.js`, `contact.js`, `_audit.js` | Shared account with sikhi.io and Panjabi University |
| Zoho Mail | akaal@sikhi.io mailbox (reply-to) | Whatever people write, including CSEA reports | Sensitive | `site/legal.html:148` | Not signed |
| Push services (Google FCM, Apple, Mozilla, Microsoft) | Payload-less study reminders | Push endpoint and timing | Low | `push-sender.js`, `push-hosts.js:6-7` | Platform terms |
| sikhi.io and Panjabi University (same controller) | SSO issuer; family password checks in both directions | Email, name, password check | Personal | `_sso.js`, `familyCredentials.js` | Same controller; shared `SSO_SHARED_SECRET` |
| Sikhi Studio organisations | Courses sent for review | Organisation name and content in; nothing about learners out | Personal (staff) | `studio-publish.js` | Roles "not yet set out in a written agreement" (`site/legal.html:166`) |
| Licensing institutions for gated courses | Their own payment and enrolment off-site; learners join by cohort code | Unknown what they hold; we send nothing in code | Unknown | `_lib.js:218-221` | **None seen.** Owner to decide roles |
| YouTube (Google) | Lesson videos (nocookie host in lessons; standard host allowed by CSP) | Visitor IP; cookies on the standard host | Low | `lesson-embeds.ts:14`, `institute/atlas.ts:150` | Google terms |
| H5P | Interactive content on `/course-tools` | Visitor IP | Low | CSP | Unknown |
| BaniDB | Gurbani line lookups from the browser | Visitor IP and the line requested | Low | `line-study.ts:44` | Public API terms |
| jsDelivr | Mermaid and Pyodide | Visitor IP | Low | `institute/lesson.ts:7`, `lab-python.worker.ts:17, 30` | Public CDN terms; pin and self-host proposed (sister audit S9) |
| Image hosts (any HTTPS) | Course images | Visitor IP | Low | CSP `img-src https:` | n/a |
| Meeting providers (Jitsi, Zoom, Meet) | Live sessions by link | What the learner gives them | Personal | OSA assessment s.1 | Each a separate controller |
| Dasvandh Network | Donate link | Nothing from us | None | `site/legal.html:152` | Separate controller |
| GitHub, npm | Source and dependencies | Code | None | | as sikhi.io |

Not used, checked in code: Clerk, OpenRouter, Google Analytics, Turnstile, advertising, payment processors.
