# Live Face suggestions on monitoring video

Only a Manager or Safety viewer authorized for the camera Site can request live names.
In enrollment, the worker chooses PPE monitoring and separately opts in to live
display in PPE and Zone views, even without an alert. The optional confirmation
field is `"liveConsentVersion":"mf05-live-v1"` on enrollment v2.0-2026. The MF05
receipt records that exact edition. MF06 retains its own version. Prior profiles
need a new explicit enrollment to enable display. A live suggestion never
confirms a case, grants access, generates an alert or modifies PPE status.

## Wire compatibility

Backend first, then Web. The v2 viewer authentication adds `"liveFace":true`.
Only a viewer's TRACKED_ANALYSIS detection may acquire the optional field
`"liveFace":{"displayName":"Example","expiresAt":"2026-12-22T10:00:03.000Z"}`.
The camera producer, HTTP, legacy clients and preliminary stage keep their old
contracts. Producer-supplied names are rejected. A legacy silent policy close
before ready can retry once without the extension, still authenticated.

## Limits and checks

The gateway samples a single isolated track per socket at most every 600 ms,
with four concurrent jobs per process and no backlog. If a track disappears,
becomes ambiguous or changes session, the gateway cancels its pending request.
The slot remains occupied until that request settles. Even a reused track ID
must collect two fresh matches after loss. When several tracks are eligible,
one first HIGH gets the next sample for confirmation. The following sample
returns to the least recently sampled track, even if confirmation failed. A matching JPEG and
normalized rectangle must be available. A minimum 60 x 90 person crop does not
guarantee usable facial detail. No matching candidates, more than 32 eligible
profiles, ambiguous matches, stale tracks or service errors withhold names.
The second sample must begin before the first capture expires. Both HIGH results
must agree within three seconds of the first result and consent must still match.
Face can use up to 2.7 seconds for HTTP within the remaining capture budget.
An expired label stays hidden while the second comparison is pending. Only a
fresh second capture on the same continuous track can supply a new label.
This is a suggestion on a continuous track, not a guarantee against a tracker
swap. Never use this overlay for authorization. Revocation may take until the
next check or the remaining label lifetime (at most three seconds from capture).
The Web only labels exact frames. When space is limited, PPE takes priority.

After approved rollout, verify with a consenting enrolled participant in a safe
test area. Check both roles, full PPE, no alert, two-person occlusion, departure,
new track, consent withdrawal, cross-site isolation and unavailable Face.
Confirm live video continues and no name crosses subjects. Do not retain images
or name-bearing screenshots in source control.

Each viewer retains up to 32 exact media frames within the existing two-second freshness window, with a combined limit of 4 Mi characters of JPEG data URLs. Expired and evicted frames cannot initiate a match. A later frame is never substituted.

For opted-in live streams the gateway logs one `camera.live_face.closed` summary
at disconnect. Compare tracked frames, rejected pairs, frames with isolated
tracks, capacity skips, requests, null results, exceptions and serialized
name-bearing frames. Null results include withheld suggestions and service
unavailability. These counters cannot prove the browser painted a label.
No images, names, track identifiers or biometric data are logged.

A byte-identical duplicate of the latest accepted tracked packet (up to 32 KiB
of ASCII JSON) is returned undecorated while fresh. It cannot become a second
match or extend a name's lifetime. Conflicting duplicates invalidate tracking.
For a fresh unresolved PPE alert the open camera tab in the Safety bell checks
again every three seconds during the first twelve seconds after capture. The
normal interval is fifteen seconds. This reads the existing scoped inbox only.

For a one-Hz camera, adjacent tracked frames up to 1,100 ms apart may retain
continuity only for a single isolated person in both frames with the same track ID,
consecutive sequence numbers and intersection covering at least 85% of the larger
box. Other tracks reset after 900 ms. This does not extend the three-second label
expiry or change confirmation or consent requirements.
