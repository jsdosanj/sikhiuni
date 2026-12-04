# Sikhi University (sikhiuni.com): Online Safety Act assessments

**Status: DRAFT FOR OWNER ADOPTION.** Drafted on 2 December 2026 from the code in this
repository and the law tracker (`compliance/docs/compliance/law-tracker/uk-eu.md`, rows
O1 to O7 and U2 to U3). It is engineering and drafting work, not legal advice. It
becomes the service's record only when the owner has read it, corrected anything that
does not match how the service is actually run, and signed section 6.

It covers three records the Online Safety Act 2023 (OSA) asks a user-to-user service
with UK links to keep:

1. the illegal content risk assessment (OSA ss.9 and 23), section 2;
2. the children's access assessment (OSA ss.35 to 37), section 3;
3. the children's risk assessment (OSA s.11), section 4.

It follows Ofcom's four steps: understand the harms, assess the risk, decide and put in
place measures, report, review and update. Ofcom's Register of Risks and Risk Profiles
were updated on 25 June 2026 (the tracker records two changes: "suicide" and
"self-harm" merged, and cyberflashing added). **Owner: check every row below against
the Register and Risk Profiles current on the day you adopt this.**

## 1. The service

| Item | Fact (from the code) |
|---|---|
| Provider | Selfless Services Ltd, England and Wales, company number 17062047, operator and data controller since 6 September 2026 (`site/legal.html`). |
| UK links (s.4(5)) | Open to UK users; English site; UK is a target market. |
| Users | Account holders aged 16 and over (self-declared month and year of birth, never stored; `functions/api/auth/`). Anyone can read public pages. |
| User-to-user functions | Course forums (posts and replies, visible to anyone who views the course, signed in or not; `functions/api/discussions.js`). Direct messages between members of the same course, request then accept, plain text, length-capped, links blocked by the filter (`functions/api/messages.js`). Group boards for course groups (`groups.js`). Peer review of submissions, anonymous by default (`peer-reviews.js`). Journal entries shared with a teacher. Teacher announcements. Teacher profiles (public only when published). |
| Uploads | Teachers and administrators upload course files, videos and profile photos; these wait in an administrator queue before they are shown (`functions/api/admin/uploads.js`). Learners can attach a file to an assignment submission, seen by the course's teachers and, in peer review, by assigned classmates. |
| Observers | A learner can give a single-use code to a parent, guardian or mentor, who then sees progress, grades, badges and attendance, but never messages, forum posts, written work or other learners (`observers.js`). The observer has no way to contact the learner through the service. |
| Live sessions | No video is hosted: a session is a link to an external meeting (Jitsi, Zoom, Meet) and an attendance record (`live-sessions.js`). |
| Not present | No public user profiles for learners, no follower graph, no recommender feed, no livestreaming, no search of users, no payments between users, no adult content, no AI chat. |
| Existing safety tools | Report buttons on forum posts and messages; signed-out report form (`/contact?topic=report`); block (all courses); mute per course; teachers hide posts and resolve reports; word and link filter (teachers can switch it off); admin review of uploads; statement of reasons to the affected person (`functions/api/_moderation.js`); per-IP rate limits; honeypot traps. New accounts start with messages with classmates off (see 4.3). |

## 2. Illegal content risk assessment (OSA ss.9, 23)

Risk levels use Ofcom's scale (negligible, low, medium, high) for this service as it is
today. "Likelihood" reflects the user base (a small, free Sikh learning community, adults
and 16 and 17 year olds), "impact" reflects the harm if it happens.

| # | Kind of priority illegal harm | How it could happen here | Risk | Measures in place | Further measures proposed |
|---|---|---|---|---|---|
| 1 | Terrorism | Forum post or DM promoting a proscribed group, or sharing terrorist material; link in a forum post. | Low | Reporting (signed in and signed out); teacher and admin removal; links blocked in DMs; statement of reasons. | Add proscribed-organisation guidance to the moderator note; treat Khalistan-related political discussion carefully (lawful political speech is not terrorism content). |
| 2 | Child sexual exploitation and abuse (grooming; CSAM, images and URLs) | An adult contacts a 16 or 17 year old learner by DM; a file attached to a submission or uploaded by a teacher contains CSAM; a link in a forum post. | Medium for grooming (DMs and under-18 users); low for CSAM | Under-16s refused at sign-up; DMs only between members of the same course and only after the recipient accepts; new accounts start with messages with classmates off; block, report, mute; links blocked in DMs; teacher and course files reviewed before display; CSEA procedure (`csea-reporting-procedure.md`). | Hash-matching is not proportionate for this size today; reassess if uploads grow. Consider an under-18 flag at sign-up so that teacher-only DM starts can apply to them. |
| 3 | Hate | Abusive forum posts or DMs about religion, caste, race, gender or sexuality, including within the Sikh community. | Medium | Filter (common slurs are not yet in it), reporting, removal, block, mute. | Extend the filter word list with a reviewed list; moderator guidance on caste-based abuse. |
| 4 | Harassment, stalking, threats and abuse | Repeated unwanted DMs or posts naming a person. | Medium | Request-then-accept DMs; decline is silent; block across all courses; daily cap of 20 requests; report and mute. | None beyond review. |
| 5 | Controlling or coercive behaviour | A partner or family member using the observer feature to monitor a learner. | Low | Observer needs a code only the learner can create; the learner sees and can remove every observer; observers never see messages or written work; every view is logged. | Mention in the notice that observers are visible to the learner (it does). |
| 6 | Intimate image abuse (and cyberflashing, added June 2026) | An image uploaded as a submission file or profile photo, or linked in a post; an explicit image sent in a DM (DMs are text only, so only as a link, which the filter blocks by default). | Low | DMs are text only; links blocked by default in DMs; profile photos and course files reviewed before display; 2-hour handling target for intimate images (India section of the notice). | Make sure the filter stays on in courses with under-18s. |
| 7 | Extreme pornography | As 6. | Low | As 6. | As 6. |
| 8 | Sexual exploitation of adults | Solicitation through DMs. | Low | As 4. | None. |
| 9 | Human trafficking | Recruitment through DMs or forum posts. | Negligible to low | Reporting, removal. | None. |
| 10 | Unlawful immigration | Facilitation offers in forums or DMs. | Negligible | Reporting, removal. | None. |
| 11 | Fraud and financial offences | Scam links or fake "donation" requests in posts or DMs; impersonation of a teacher or the operator. | Low to medium | Links blocked in DMs; teacher badges on posts; reporting; the Donate button goes only to dvn.org. | Add a line to the course forum view that staff never ask for money or passwords. |
| 12 | Proceeds of crime | Unlikely: no payments between users. | Negligible | No payment features. | None. |
| 13 | Drugs and psychoactive substances | Sale offers in posts or DMs. | Low | Reporting, removal, links blocked in DMs. | None. |
| 14 | Firearms, knives and other weapons | Sale offers; note that kirpan and shastar discussion in a religious or historical context is lawful. | Low | Reporting, removal. | Moderator note distinguishing religious articles from offers to sell weapons. |
| 15 | Encouraging or assisting suicide or serious self-harm (merged June 2026) | A post or DM encouraging a learner to harm themselves. | Low | Reporting, removal, block. | Moderator note with crisis resources to send to a learner at risk (Samaritans 116 123 in the UK). |
| 16 | Foreign interference | Coordinated state-linked posts. | Negligible | Reporting, removal. | None. |
| 17 | Animal cruelty | Images or videos of cruelty in uploads or links. | Negligible | Upload review, reporting. | None. |

**Other illegal content** (non-priority offences, such as defamation or copyright
infringement): handled through the report form, the copyright notice procedure in the
legal page, and removal with a statement of reasons.

**Overall:** low for most kinds; medium for grooming, hate and harassment because of
DMs between course members and the presence of 16 and 17 year olds. The service is not a
large or high-risk service under the Codes. The Codes measures that apply to all
user-to-user services are: a named person accountable for compliance (6 below), content
moderation that takes down illegal content swiftly, a reporting and complaints system
(signed-out form, report buttons, appeals), terms that explain these, and a way to
remove accounts of proscribed organisations.

## 3. Children's access assessment (OSA ss.35 to 37)

1. **Is it possible for children to access the service?** Yes. Accounts are open from
   16, so people aged 16 and 17 (children under the Act) can hold accounts. Public pages,
   including course forums, can be read without an account by anyone. The service does
   not use highly effective age assurance; the age step is self-declaration.
2. **Is the child user condition met?** Treated as **yes** (precautionary). The service
   is an educational service on religion and history that is likely to attract 16 and
   17 year olds, and Ofcom expects services without highly effective age assurance to
   conclude this. We have no measurement of how many child users there are.

**Conclusion:** the service is likely to be accessed by children. The children's risk
assessment (section 4) and the Protection of Children Codes apply. Repeat this
assessment at least once a year and before any significant change (for example
admitting under-16s, or adding livestreaming or public learner profiles).

## 4. Children's risk assessment (OSA s.11)

### 4.1 Content harmful to children

| Category | Kind | How it could reach a 16 or 17 year old here | Risk | Measures |
|---|---|---|---|---|
| Primary priority | Pornography | Link or upload, as 2.6 | Low | As 2.6. |
| Primary priority | Suicide, self-harm (now treated together) | Forum post or DM | Low | As 2.15. |
| Primary priority | Eating disorders | Unlikely in course forums | Negligible | Reporting, removal. |
| Priority | Abuse and hate | Forum posts and DMs | Medium | As 2.3 and 2.4. |
| Priority | Bullying | Classmates in forums, group boards, DMs, peer review comments | Medium | Block, mute, report, teacher hide; peer reviews anonymous and teachers can hide them. |
| Priority | Violent content | Historical lessons about battles and martyrdom contain descriptions of violence; this is educational content written or reviewed by the provider, not user content. | Low | Course material is reviewed before publication. |
| Priority | Harmful substances | Unlikely | Negligible | Reporting. |
| Priority | Dangerous stunts and challenges | Unlikely | Negligible | Reporting. |
| Non-designated | Content about religious purity or caste that shames a young person | Forum posts | Low | Reporting, moderator guidance. |

### 4.2 Functionalities and risk factors (by feature)

| Feature | Risk to children | Notes |
|---|---|---|
| Forums and discussions | Medium (bullying, hate) | Public to readers; named posts; teacher moderation; filter. |
| Direct messages | Medium (grooming, harassment) | Course members only; request then accept; text only; links blocked by default; block; report; mute; **new accounts start with messages with classmates off and must opt in; conversations with a course's teachers still work.** Teachers can read DMs only when the course setting says so and learners are told. |
| Group boards | Low to medium (bullying) | Members and the course's teachers only; course settings apply. |
| Peer review | Low (bullying) | Anonymous by default; feedback only; teacher can hide a review. Hiding a peer review does not yet send a statement of reasons. |
| Observers | Low (coercive monitoring) | Learner-created code; learner sees and removes observers; no contact channel. |
| Uploads | Low | Teacher and course files reviewed before display; learner submission files are seen by teachers and assigned peer reviewers only. |
| Live sessions | Low to medium | External meeting links only; the risk sits with the external service; teachers create the links. |
| Activity timer | Not a content harm; a design and data point (Children's Code). **Off by default for new accounts.** | |

### 4.3 Measures taken on 2 December 2026

- New accounts start with **messages with classmates off** and the **activity timer
  off** (Children's Code standard 7; UK GDPR Art. 25(1A)). Existing accounts keep the
  behaviour they had until they choose. Code: `functions/api/_new-account-defaults.js`.
- A **signed-out report form** with the URL, category, explanation and good-faith
  statement, rate-limited, with a honeypot (`functions/api/contact.js`).
- A **statement of reasons** to the person affected when a teacher or administrator
  hides a forum post, rejects an upload or hides a direct message, with an appeal route
  (`functions/api/_moderation.js`).
- Published **moderation, appeals and complaints** sections in the legal page, in
  English and Panjabi.

### 4.3a Measures taken on 4 December 2026

- **Report buttons** on group board posts, peer reviews a learner receives, direct
  messages and public teacher profiles, with seven reason categories (illegal content,
  harassment or bullying, hate, sexual content or grooming concern, spam, self-harm,
  other). They file into the existing report queue (admin Feedback tab and the
  akaal@sikhi.io inbox; message reports stay in the message report queue). Reporter
  identity is visible to moderators only. Code: `functions/api/report.js`.
- **Clear profile**: administrators can clear a display name (neutral placeholder), bio
  or profile picture, audited, with a statement of reasons (`functions/api/admin/users.js`).
- **Name and bio filter**: slurs, sexual content, phone numbers, contact requests for
  other apps and (in names) links are refused when a name or bio is set or changed
  (`functions/api/_profile-filter.js`). Caste terms await the owner's reviewed list.
- Block and mute for direct messages were already in place (checked).

### 4.4 Further measures proposed (owner to decide)

1. Record "under 18" at the age step (only the fact, not the date of birth) so that
   under-18s can get teacher-only DM starts whatever their own setting, and the timer
   locked off.
2. Statement of reasons for hidden peer reviews and group board posts.
3. A reviewed word list for hate and caste-based slurs in the filter.
4. A short moderator guide (crisis resources, religious-article context, CSEA steps).
5. Watch OSA s.214A regulations (proposed, end of 2026) for under-18 defaults.

## 5. Review

Review this document at least once a year, after any significant change to the
service, after Ofcom changes its Register, Risk Profiles or Codes, and after any serious
incident. Keep each signed version.

## 6. Owner adoption

| Item | Entry |
|---|---|
| Person accountable for online safety compliance | Jasvant Dosanjh (owner to confirm) |
| Checked against Ofcom Register and Risk Profiles dated | ______ |
| Corrections made | ______ |
| Adopted on | ______ |
| Signature | ______ |
| Next review due | ______ |
