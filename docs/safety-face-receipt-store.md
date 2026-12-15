# Trusted Safety Face consent receipts

`appendSafetyFaceGrant` and `appendSafetyFaceRevocation` append to the existing
Safety-purpose receipt tables inside a caller-owned transaction. They read only
profile metadata and bind Site, Worker, profile revision and immutable source
record/hash. Equal retries return the original ID; conflicting reuse rejects.
Revocation preserves the original grant and can still be recorded after the
profile changes or is revoked. Encrypted templates are not read or returned.

These persistence helpers are not HTTP endpoints and do not authenticate their
caller. `FaceEnrollmentService` is the trusted intake: the Worker's one-session
confirmation capability binds the selected PPE (`SAFETY_MF05`) and/or Zone
(`SAFETY_MF06`) purposes to the enrollment. Both selections are optional and
unchecked by default. Old clients that omit them grant no Safety purpose.
The server pins the Safety consent text version, takes a millisecond timestamp
from PostgreSQL and refuses a confirmation replay with different selections.
Completion saves the profile and its database-owned revision, then creates
purpose-specific source IDs and hashes before appending receipts in the same
transaction. Request bodies never supply trusted source hashes or profile IDs.
Existing enrollment consent and existing profiles are never backfilled into
Safety consent. The forward migration's rollback refuses retained Safety data.

Transactions must roll back on failure. Serialization/deadlock errors require
retry of the whole transaction, not a partial append. The caller remains
responsible for bounded retries. Replay returns historical receipt identity,
not current eligibility; use the existing candidate/profile readers for that.

PostgreSQL tests use synthetic records in owned schemas and cover initial
ineligibility, scoped/stale rejection, identical and conflicting retry, fresh
concurrent append, revocation and post-profile-change revocation. No public
model, camera or live activation is performed by these tests.

## Camera suggestions

The separate scoped `face-suggestion` endpoint uses the original PERSON crop and
only profiles eligible for the alert's purpose. A returned model reference must
belong to the exact candidate set sent for matching. After external I/O, the
Backend reauthenticates the Safety session and rechecks profile revision,
consent and Worker scope in a serializable transaction. A manual RESOLVE or
CLEAR suppresses the suggestion. Matching does not mutate the episode revision,
create notifications or grant Zone access. Its response is a suggestion for
human review, not a verified identity.

This initial implementation is request-bound when a case is opened. It does not
yet persist suggestion results or enrich every closed inbox row in the
background. Live Face configuration and model acceptance require separate
release verification; source tests are not live recognition proof.
