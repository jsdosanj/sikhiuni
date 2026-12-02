# Sikhi University: child sexual exploitation and abuse (CSEA) reporting procedure

**Status: DRAFT FOR OWNER ADOPTION.** Drafted on 2 December 2026. Engineering and
drafting work, not legal advice. The owner should confirm each reporting duty with a
lawyer before adopting it, then sign the last section.

## Why this exists

- **United Kingdom, Online Safety Act 2023 s.66** (duty in force from 7 April 2026 per
  Ofcom's date list): report detected and unreported CSEA content to the National Crime
  Agency (NCA). For a provider outside the UK this covers UK-linked content.
- **United States, 18 U.S.C. 2258A**: a provider of an electronic communication service
  or remote computing service that obtains actual knowledge of apparent child sexual
  abuse material must report it to NCMEC's CyberTipline as soon as reasonably possible,
  and preserve the report's contents for one year (as amended by the REPORT Act 2024).
  The operator is in Washington, United States.
- **European Union, Digital Services Act Art. 18**: tell the police of the member state
  concerned (or Europol) of a suspicion of a criminal offence that threatens a person's
  life or safety.
- **India, IT Rules 2021**: act on content showing a person's private area or a sexual
  act within 2 hours of a complaint.

## Where reports arrive

- The signed-out report form, category "Child sexual abuse or exploitation": stored in
  the `feedback` table as `report:child_sexual_abuse` and emailed to akaal@sikhi.io with
  the subject starting `URGENT`. Name and email may be blank.
- Report buttons on forum posts (`discussion_reports`) and direct messages
  (`dm_reports`).
- Upload review queue (Admin, Uploads).
- Any email to akaal@sikhi.io.

## Steps (target: start within 2 hours of the report being seen)

1. **Do not open, download, copy, forward or screenshot suspected CSAM.** Do not email
   it to anyone, including yourself or a lawyer. Viewing only as far as needed to
   confirm what it is.
2. **Make it unavailable at once:**
   - forum post: Admin, Moderation, Hide message (reason: "Removed under our child
     safety rules."; ground: unlawful);
   - direct message: resolve the report with Hide message;
   - upload: Admin, Uploads, Reject (this deletes the stored file, so first do step 3);
   - account: if the content is clearly CSAM or grooming, stop the account. **There is
     no suspend button yet** (owner item): until there is, sign the person out
     everywhere by deleting their rows in `sessions`, and mute them in every course
     they belong to, then decide on closing the account once step 3 is done.
3. **Preserve, without copying the image itself:** note the record id, the R2 object
   key, the uploader's account id, the time of upload, the IP address and country from
   the audit log (`events`), and the reporter's reference. For an R2 object that must be
   kept for the authorities, do not reject it; mark the record as hidden and restrict
   access instead, and ask the NCA or NCMEC how they want it preserved.
4. **Report:**
   - **NCMEC CyberTipline** (https://report.cybertip.org/), as a US provider, for
     apparent CSAM;
   - **National Crime Agency**, using the reporting route Ofcom and the NCA publish for
     regulated services, where the content or the people involved are UK-linked;
   - **police**, where a child is in immediate danger (in the UK 999; in the US 911),
     or where DSA Art. 18 applies (police of the EU member state concerned, or Europol).
5. **Do not tell the uploader that a report was made.** The statement of reasons for
   this kind of removal should say only that the content broke the child safety rules.
   (Owner: confirm with the lawyer whether a statement of reasons may be withheld or
   delayed where it could prejudice an investigation.)
6. **Record** in the incident log: date and time seen, actions and times, report
   numbers from NCMEC and the NCA, who did each step. Keep the record for at least one
   year, or longer if the authorities ask.
7. **Look for related accounts and content** (same IP hash, same email domain, other DMs
   from the same sender) and repeat steps 2 to 6 for each.
8. **Review** within 7 days: what let it happen, and whether a change is needed to the
   risk assessment (`osa-risk-assessment.md`).

## Grooming (no image)

For messages that look like an adult grooming a 16 or 17 year old: hide the messages
with a reason, stop the sender's messaging (mute in every course; see step 2 on
accounts), report
to the police where there is a risk to the child, and to the NCA or NCMEC where the
law requires it. Contact the learner with safety resources (in the UK: Childline 0800
1111, CEOP at ceop.police.uk).

## Owner adoption

| Item | Entry |
|---|---|
| Person responsible | Jasvant Dosanjh (owner to confirm) |
| Backup person | ______ |
| NCMEC CyberTipline account registered (ESP registration) | ______ |
| NCA reporting route confirmed | ______ |
| Lawyer confirmation of duties | ______ |
| Adopted on | ______ |
| Signature | ______ |
