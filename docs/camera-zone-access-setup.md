# Camera Zone access setup

Camera setup exposes the selected Zone's effective policy: unrestricted,
permission required, or prohibited for everyone. Editing an unlocked policy
preserves its PPE requirements. Linked policies stay locked; create a separately
named Zone and link the correct camera polygon when changing that policy.
Saving the Zone policy is separate from saving geometry and receiving the AI
worker's configuration acknowledgement.

For a permission-required Zone, Camera Setup lets the operator select a Worker
with active Face enrollment at the same Site. During creation, save the Zone
before opening permissions. The shortcut preselects that Worker in the saved
Zone and keeps the enrollment filter enabled. Selection alone grants no access.

The permission shortcut opens the exact Site and Zone and is disabled while a
polygon has unsaved changes or is saving. A saved Zone outside the first list page
is retained through a scoped server query. A failed detail read clears selection
and prevents drawing against another Zone.

## Drawing and checking the result

Choose the camera and Zone, then use **Get image and draw region** to open
the editor with a current reference. **Get configuration image** checks the
camera view separately. Neither action saves geometry. When a reference is
newer than the camera list, the panel refreshes that list and waits for an
explicit start on the matching revision. A late region lookup cannot redirect
a drawing request. Switching Site or camera drops the previous region ID.

The Worker picker shows the prerequisite that needs attention and who can
act on it. If a Worker lacks a contractor, check the profile first. The
permission screen remains scoped to the selected Site, Zone and Worker.

After sending a saved configuration to a physical camera host, use **Refresh
AI status** to read its receipt again. This action sends no apply command.
A rejection takes precedence over the earlier request acknowledgement.
Check video freshness separately even when the revision is confirmed.

## Leaving Camera Setup

An unsaved polygon or camera PPE policy prompts the operator to keep editing
or discard changes when leaving through the app or its browser history.
Navigation attempted during a save is cancelled. It is never queued for
later. Reloading or closing the page uses the browser's own warning when
available. Drafts do not persist across reloads. Mandatory sign-in takes
priority over draft protection.

When the AI host list fails to refresh after a revision conflict, retrying
only refreshes the available hosts. After the refresh succeeds, check the
current configuration and apply it explicitly. A successful background
refresh also clears the failed lookup state for that camera.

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

## Identity names in collapsed notifications

The frame inbox optionally includes `confirmedIdentity` alongside its existing
cached `faceSuggestions`. It contains the active same-Site Worker and `MANUAL`
verification label only for a current `RESOLVE` on that case's exact original
source. The notification bell and collapsed frame list display that name without
opening a case or starting Face inference. A cleared/superseded decision, inactive
Worker, different observation, invalid subject snapshot or evidence digest leaves
this field absent; a nearby tracked frame never inherits the manual name.

Automatic Face matches retain their separate **Gợi ý danh tính · Chưa xác minh**
label and current consent/profile checks. A HIGH SAFETY_MF05 suggestion for a PPE
finding can show its name on the bell when the optional case field
`ppeFaceSource` matches the original observation. For example, the event ID,
personObservationIndex (e.g. 0) and sha256 must all equal those of `source`.
PPE matching prefers that observation over later tracked frames. A match on a
different frame, an older server without this field or a Zone-only suggestion
leaves the bell anonymous. Detail retains technical suggestions for review.
This additive Backend-to-Web field does not change the AI event contract.
The bell distinguishes an unverified arrival from a revoked profile and an
unavailable access check. None of these states establishes a denial or a grant.
Neither displayed name grants Zone
access or suppresses PPE findings. Servers omitting the optional field remain
compatible. This HTTP presentation addition does not change AI event schemas,
model inputs, raw evidence or persistence schema.
