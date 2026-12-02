# Private browser worker control, v1

Backend owns assignment. An AI source host accepts these commands only with its
server-only source-control Bearer token, an exact `X-SmartSite-Camera-Id` header,
and a configured Site scope. No route is exposed through the browser API client.
All responses use `Cache-Control: no-store`. Service credentials, reader grants,
generation secrets, source paths and process identifiers must not be logged.

Routes are `/v1/browser-workers/{siteId}/{cameraId}/{generationId}/{action}`.
`POST start` accepts the strict object in `schemas/v1/browser-worker-start.json`.
`POST stop` accepts exactly `{}`; `GET status` accepts no body or query options.
Successful replies are exactly `{ "state": "RUNNING" | "STOPPED",
"generationId": "<the requested generation UUID>" }`.

Example start (synthetic secrets only):

```json
{
  "cameraExternalId": "browser-demo",
  "reader": {
    "siteId": "11111111-1111-4111-8111-111111111111",
    "cameraId": "22222222-2222-4222-8222-222222222222",
    "leaseId": "33333333-3333-4333-8333-333333333333",
    "readerSecret": "rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr"
  },
  "generation": {
    "workerGenerationId": "44444444-4444-4444-8444-444444444444",
    "streamSessionId": "33333333-3333-4333-8333-333333333333",
    "secret": "ggggggggggggggggggggggggggggggggggggggggggg",
    "expiresAt": "2030-01-01T00:01:00.000Z"
  }
}
```

The host also validates path/header/body identity equality, a current generation,
and `reader.leaseId === generation.streamSessionId`. The schema cannot express
these cross-field and time-dependent rules; both producer and consumer tests must
verify them. Model, executable, Backend URL and private directories come from the
reviewed host template, never from a request. Start does not change any camera
policy or grant access to the database.

Repeating an identical generation start is idempotent. A conflicting live owner
returns 409. Exhausted configured capacity returns 503. Stop concerns only the
requested owned generation; it must not terminate another generation. A STOPPED
reply confirms that generation has no live owned child, including a generation
that never started. An ambiguous start must be followed by a confirmed stop before
Backend revokes/releases ownership. Failed stop confirmation retains the fence;
it must not trigger a replacement worker. Expiry and host shutdown stop owned
children. Restart never adopts an unknown process.

This additive private control protocol does not change observation schemas or
legacy physical source routes. Backend canonical bytes merge first; any AI schema
vendoring/provenance is finalized against that immutable Main commit afterward.
Linked implementation PRs can be reviewed before that point, but cross-repository
release acceptance must state that final pairing is still pending.
