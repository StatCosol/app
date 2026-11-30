# Translation catalogues

One JSON file per language (`hi` Hindi, `te` Telugu, `ta` Tamil, `kn` Kannada).
Each entry is `"English text shown in the app": "translation"`. English needs no file:
any text missing here simply shows in English.

**All translations are machine-drafted and need review by a native speaker** before
they are relied on for statutory or payroll meaning.

Rules for editors
- Keep `{placeholders}` exactly as they are (`{name}`, `{count}`, `{date}` …); move them
  wherever the sentence needs them.
- Keep statutory terms recognisable: PF, ESI, UAN, EPS, IFSC, PAN, ESIC IP, C/Off, OT.
- Do not change the English key; if the English wording changes in a screen, the key changes too.

Check after editing (from `frontend/`):

    node --test i18n-pwa.test.cjs            # every ESS string translated, placeholders kept
    node i18n-pwa.test.cjs --missing te      # list English strings Telugu still lacks
