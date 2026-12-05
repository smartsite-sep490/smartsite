# Combined Mask and MF06 authority profile

`tracked-v18-identification-ppe-mask-authority` is an explicit source capability.
Its migration inventory is exactly the complete
`tracked-v17-identification-ppe-authority` inventory followed by the existing
`MaskPolicyStorage1795046400017` once. No recorded migration body is changed.
Old profile inventories, the CLI default, explicit-schema requirement,
`synchronize=false` and `migrationsRun=false` remain unchanged.

`tracked-v18-identification-ppe-mask` remains the separate storage/management
profile. It does not install authority migrations 0012–0016 and does not permit
MF06 retrospective commands. The authority capability predicate accepts exactly
the old full authority profile and the new combined profile. Enqueue must still
be enabled, run in the owning transaction and satisfy capacity, exact subject,
accepted identity and retained event admission. Roles and Site scope do not
change. Current-profile selection does not rewrite historical event readers.

Schema readiness derives from the selected migration inventory. Camera PPE
startup additionally checks Mask migration 0017 and its validated tracked-route
constraint for either Mask profile. MF06 release admission still requires its
qualified release, current schema, baseline, witness, epoch and source registry.
A fresh combined schema has no active epoch and remains unavailable for
operational MF06 admission.

The frozen authority registry and function/trigger capture bodies are unchanged.
CAMERA already records `configuration_version`; v2.1 commands use the existing
authorized `CAMERA_PPE_POLICY_UPDATE` transaction, immutable bundle issuance and
commit witness. Mask policy is PPE evidence policy, not Zone authorization.
Isolated PostgreSQL coverage compares the old authority registry, exact stored
function bodies/configuration, trigger arguments, epochs, baselines, receipts
and retained bundles before/after migration. A v2.1 write captures the CAMERA
revision; replay creates no additional revision or gap. Capture tampering remains
denied. Expanded history prevents destructive rollback; the migration does not
purge history or silently replace a baseline.

Release packaging and operational acceptance remain separate. The final source
needs a reviewed writer closure including v2.1 commands, retained policy readers,
profile selection and the retrospective gate. Generate immutable release bytes
from that final source and rehearse the reviewed epoch rollover. Do not repin a
manifest digest or change the environment hash to make an existing epoch pass.
Preserve old epochs and event-time readers. No model, runtime, production schema,
cloud profile or active epoch is changed by this source work.

Producer qualification must use a checkpoint compatible with the selected AI
adapter. The current `unified15-mask-only` adapter requires the exact unified-15
taxonomy and forwards class 11 Mask / class 12 NO-Mask. A two-class checkpoint
using indices 0/1 is not compatible merely because its labels describe Mask.
Accuracy and live runtime acceptance remain separate from this database profile.
