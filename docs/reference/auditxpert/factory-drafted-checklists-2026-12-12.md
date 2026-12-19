# Factory categories drafted in-house: Arms Act, Dangerous Machine, Telangana Fire Force

Added 2026-12-12. The supplied Factory index named three categories for which no export was ever supplied. They were drafted in-house from the Acts and Rules so the Factory checklist has no gap. **They are drafts for the compliance team to correct**, not a supplied checklist.

| Category (name as in the index) | Points | Marks | Point ids |
| --- | --- | --- | --- |
| Arms Act 2018 | 23 | 53 | `factory-arms-act-2018-1` … `-23` |
| Dangerous Machine 2018 | 16 | 34 | `factory-dangerous-machine-2018-1` … `-16` |
| Telengana_Fire Force_2018 | 25 | 54 | `factory-telengana-fire-force-2018-1` … `-25` |

The catalogue is now 25 categories and 1,722 points (Factory: 21 categories, 1,537 points). The data is in `backend/src/audits/data/factory-drafted-checklists.ts`. `CATALOGUE_VERSION` is unchanged on purpose: an audit in progress keeps working and simply gains three more categories it may add to its scope.

## Rules for changing these lists

Point ids are positional and are stored against saved answers. Add new points at the end of a list. Never reorder or delete a row. Reword a point only when its meaning stays the same.

## What each list rests on, and what to check

### Arms Act

Sources read: the Arms Act 1959, the Arms (Amendment) Act 2019 and the Arms Rules 2016 (text consolidated to the October 2017 amendment).

- **Most factories keep no firearms.** Point 1 asks that first; where none are kept, the rest is marked not applicable.
- The limit of two firearms and the five-year licence period come from the 2019 Amendment Act. The Rules text read still says three firearms; the Act prevails.
- **Not read:** amendments to the Arms Rules after October 2017, and any Telangana order on fees. Rule and form numbers should be checked against the current Rules.
- The Rules have no provision on armed guards supplied by an outside security agency. Point 23 rests on section 3 alone (nobody carries a firearm without a licence). The Private Security Agencies (Regulation) Act 2005 was not read.
- No rule was found requiring a company that merely holds a licence to keep an arms register, so none is asked for.

### Dangerous Machine

Sources read: the Dangerous Machines (Regulation) Act 1983 and the Dangerous Machines (Regulation) Rules 2007.

- **This Act does not reach an ordinary factory.** It covers power threshers and machines for the agricultural or rural sector that the Central Government notifies; the 2007 Rules deal with power threshers, power-operated chaff cutters and power-operated sugarcane crushers. Machine guarding in a factory comes from the Factories Act. Point 1 asks whether the factory makes, deals in, owns or operates such a machine; where it does not, the rest is marked not applicable.
- **Not confirmed:** that Telangana has notified the Act into force in the State (section 1(3)), and any Telangana rules under it. The state-prescribed forms, registers and first-aid arrangements are therefore described in general words.

### Telangana Fire Force

Sources read: the Telangana Fire Service Act 1999 and the Fire and Emergency Operations and Levy of Fee Rules 2006 as published by the Telangana fire department, with the department's Government orders and circulars.

- **Section 13 does not name industrial buildings.** It names commercial or business buildings of more than 15 metres. The department applies it to industries above 15 metres, and point 1 is worded that way.
- **Renewal of the no objection certificate has no section or rule.** It rests on G.O.Ms.No.71 of 2010 and a 2016 circular, and the department's own statements of the period differ (every year, or every five years). Point 6 therefore asks only that the certificate is current, "as stated on the certificate".
- **Third-party audit:** a 2020 circular asked for a yearly certificate for industrial buildings of 15 to 30 metres; G.O.Ms.No.15 of 2026 says January and July. Point 19 uses the 2026 order; its annexures were not readable.
- Drills, trained staff, the 6 metre access way and the evacuation plan are conditions printed on the final certificate (Form 20), enforceable through section 13(4). They are not sections of the Act.
- The Act has no provision for appointing a fire officer, so none is asked for.
- Draft amendments to the Act were published for comment in April 2026. Nothing found shows they were enacted.
