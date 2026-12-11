# Camera Zone access setup

Camera setup exposes the selected Zone's effective policy: unrestricted,
permission required, or prohibited for everyone. Editing an unlocked policy
preserves its PPE requirements. Linked policies stay locked; create a separately
named Zone and link the correct camera polygon when changing that policy.
Saving the Zone policy is separate from saving geometry and receiving the AI
worker's configuration acknowledgement.

The permission shortcut opens the exact Site and Zone and is disabled while a
polygon has unsaved changes or is saving. A saved Zone outside the first list page
is retained through a scoped server query. A failed detail read clears selection
and prevents drawing against another Zone.

Access setup initially filters Workers to active Face enrollments. This metadata
does not disclose templates and is not a verified identity, Safety Face consent,
or an access grant. Existing roles remain authoritative: Manager approves
assignments and Contractor permissions; Contractor Representative grants access
to individual assigned Workers. Changing Worker, Zone, assignment or parent
permission clears dependent selections before another command can be sent.
Worker deep links preserve status inspection, including unregistered or restricted
profiles, by opening the full scoped Worker list. The filter is a usability choice,
not an authorization boundary.

## Safety observations

- Prohibited for everyone: entry can produce a prohibited-entry finding without
  Face identity.
- Permission required, verified and allowed: no intrusion finding. PPE findings
  remain independent.
- Permission required, verified but unauthorized: unauthorized-entry finding.
- Permission required, identity unavailable: Safety receives "Người lạ vào khu
  vực, chưa xác minh được danh tính". The assessment stays `UNAVAILABLE`, with no
  Worker or profile revision assigned. Existing Safety/Contractor review remains
  available; unknown identity never becomes an access grant or a named Worker.

Unknown notices require a trusted initial assessment, its archived Site/Zone
authority with permission-required policy, and sealed frame evidence. Synthetic,
retrospective, invalid-binding and unrestricted-policy assessments cannot create
this notice. Projection and delivery reuse existing episode deduplication and
Site-scoped Safety recipients.

## Verification boundary

Regression tests cover policy/PPE preservation, dirty-draft navigation, selection
of a newly created 21st Zone, unavailable detail reads, dependent grant selections,
scoped active-enrollment metadata, and PostgreSQL UNKNOWN/DENIED/ALLOWED projection
through the actual Safety inbox and original-frame evidence lookup.

These checks do not establish a real enrolled person's camera identity or physical
entry acceptance. Those cases remain deferred until the participant is ready.
Manager/Safety sessions on one test computer do not establish two-device testing.
The AI detector and its per-item camera accuracy are validated separately.
