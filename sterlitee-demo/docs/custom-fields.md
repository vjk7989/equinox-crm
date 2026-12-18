# Custom fields: interface (OA1.2)

Lib: `functions/src/crm/customFieldsLib.ts` (browser-safe, no imports). Settings: `CrmSettings.fields: FieldDef[]` (`src/crm/crmSettings.ts`).

- `FieldDef { id, entity, label, type, listId?, required, order, section, viewRoles[], editRoles[], showInList, filterable, active, builtIn? }`
- `type`: text | number | date | select | multiselect | checkbox | file. select/multiselect need `listId` (an admin master list id).
- `entity` is an open string (`^[a-z][a-z0-9_]{1,29}$`); `KNOWN_ENTITIES` = leads, units, deals, customers, vendors, employees, visits, payments, tasks.
- `id` matches `^[a-z][A-Za-z0-9]{0,39}$`, unique per entity. Values live at `record.custom[id]`.
- Roles: empty `viewRoles`/`editRoles` = every role; `admin` always passes; `null` role = server (no filtering).
- `inactive` hides the field everywhere, data stays. `builtIn` fields cannot be deleted: call `protectBuiltIns(next, previous)` on save.
- No `fields` saved yet = seeded lead fields (`fundingSource`, `purchaseTimeline`, `decisionMakers`; lists `c-fundingsources`, `c-purchasetimelines` come from OA1.8a). A saved array, even empty, is the admin's own set.

## Functions
- `sanitizeFieldDefs(raw)` -> `FieldDef[]` (used by `sanitizeCrmSettings`).
- `visibleDefs(defs, entity, role)` / `editableDefs(defs, entity, role)` -> active defs in admin order.
- `validateValues(defsOfOneEntity, values, role, { lists, partial })` -> `{ ok, values, errors }`.
  - `lists`: use `activeListItems(settings.lists)` (built-in lists by name, admin lists by `c-…` id; values stored are item ids).
  - Output `values` contains only fields the role may edit; merge: `custom = { ...record.custom, ...values }`. A sent empty value gives `null` (clears; checkbox gives false).
  - `partial: true` for updates (required only checked for keys sent). Errors are `{ [fieldId]: message }`.
- File values are Storage paths `custom/<entity>/<recordId>/<fieldId>/<name>` (string, <=300 chars). `MAX_CUSTOM_KEYS` = 100 for the rules map limit.
