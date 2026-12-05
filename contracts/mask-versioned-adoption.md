# Mask camera protocol foundation (not operational)

`schemas/v1.8/technical-observation-event.json` adds `MASK` to explicit CAMERA
PPE observations. REGION observations retain the existing eight-family schema;
Harness and Hook remain PRESENT_ONLY. `schemas/v2.1/camera-policy-configuration-bundle.json`
permits six unique explicit required items, including Mask, at camera and region
scope. Inherit and disabled policy semantics are unchanged.

These are **opt-in canonical artifact definitions only**. Existing public
validators, ingestion, policy constants, database constraints, clients, UI
capabilities and AI runtime do not accept/select the new versions yet. Schema
validation alone does not prove same-person ownership, geometry, continuity,
bundle hashing, model capability or Backend admission. Do not register an
Ajv-only validator as a replacement for the semantic admission checks.

An explicit shared decoder, `parseCameraPolicyConfigurationBundleV21Payload`,
is available from `@smartsite/contracts/camera-policy-configuration-bundle-v21`.
It checks the original content hash, six-item policies and existing metadata/
geometry bounds while returning the original2.1 content. Its separate versioned
types do not widen the old five-item policy constants or2.0 decoder. Backend
issuance, history readers, event1.8 admission and AI configuration consumers are
still unregistered; the callable decoder does not enable an API, picker or model.

`validateTrackedMaskPpeEvent` is the explicit semantic validator for event1.8.
It retains the tracked-frame, geometry, original PERSON ownership and continuity
checks used by event1.7. Existing validators remain version-closed. Exporting this
validator does not register Backend ingestion, apply a policy, or establish an
identity or authorization decision.

The Backend can use that validator when checking previously stored frame parts.
Frame assembly still checks the stored payload hash, common scope and original
person references. Incoming worker admission remains limited to v1.5–v1.7.

The unregistered Mask storage migration rehearses v1.8 raw events and v2.1
bundles on the existing tracked schema. It preserves the generation wire fence
and bundle command metadata. A rollback is allowed only while no v1.8
generation/event or v2.1 bundle has been recorded.

The Backend stored-policy reader accepts v2.1 when the caller explicitly
requests that version. It resolves the original Site, camera, configuration and
view revisions and checks the retained hash. Existing calls still read v2.0.

Released event schemas through1.7 and configuration schemas1.0/2.0 are unchanged.
Old readers must reject the new versions; changing `PPE_ITEMS` globally at this
stage would silently widen old policy decoders and is deliberately avoided.
No table, migration, role, runtime dependency, model or operational flag changes
belong to this contribution.

Synthetic examples pin these canonical SHA-256 values:

| Artifact                                | Hash                                                               |
| --------------------------------------- | ------------------------------------------------------------------ |
| v1.8 Mask event                         | `c3df004996d6f2d70003393e9bea7efd323e2baedb93a097fe9bd79d41527ae1` |
| v2.1 bundle body (without bundleSha256) | `05f703a6aa84ff9c181b66cd41e5aa9445c80db1d18b73a177614b10f42359a9` |

## Management source continuation (2026-12-05)

The source now provides strict `camera-ppe-policy-command-v21` parsers and
versioned management API/client methods under `ppe-policy/v21`. These commands
adopt or upgrade explicitly, bind replay content to the endpoint schema, and
preserve legacy five-item parsing/hashes. Existing retained readers/writers keep
schema lineage; the authorized worker v2 route selects the currently issued
schema. The explicit storage-only `tracked-v18-identification-ppe-mask` profile
registers the guarded Mask migration without changing old/default profiles.

This supersedes the earlier foundation-only statements about these specific
source paths. The existing grouped frame inbox is the canonical Safety bell notification
path; legacy flat Mask notification mapping/storage remains unsupported. UI
capability activation, paired AI deployment, model qualification and runtime
rollout remain unverified. No canonical schema/example bytes change in this management slice.

## Required staged adoption

1. Merge the reviewed canonical artifacts here; vendor identical bytes from the
   resulting immutable Main SHA into `smartsite-ai`, preserving provenance.
2. Add explicitly version-aware shared parsers/types and Backend old/new readers.
   Preserve descriptor/size, geometry, cross-Site, original-person, continuity,
   raw-payload and hash checks. Do not rewrite old history or version pins.
3. Review and test forward migrations for the existing policy, bundle, wire and
   notification constraints. Add Mask evaluator/notification handling while
   preserving subject episodes and grouped inbox revisions. Add no new tables.
   A rollout may not issue2.1/1.8 while any consumer/storage guard still rejects it.
4. AI adopts the new versions explicitly. Only a supported/qualified profile may
   advertise Mask; only explicit `NO-Mask` evidence can reach temporal Missing
   confirmation. Absence/ambiguity remains unknown. Legacy profiles stay unchanged.
5. Enable the Web picker after consumer/schema capability is available, then
   verify paired contracts, real PostgreSQL, grouping, rendering and failure paths.
6. Operational DB/model/camera rollout requires its separate review. Canonical
   artifact publication is not runtime activation, model qualification or a claim
   that all eight PPE families are complete. Harness/Hook still cannot be required
   as a Missing rule or treated as proof of correct fit or anchorage.
