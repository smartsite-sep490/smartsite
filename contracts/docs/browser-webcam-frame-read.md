# Browser webcam frame read

The AI service can request the newest frame after its last accepted sequence.
The response uses the existing `CameraMediaFrame` contract. For this source the
frame session ID is the browser capture lease ID, and capture time and sequence
are preserved from the upload.

```http
GET /api/v1/integrations/ai/sites/{siteId}/cameras/{cameraId}/browser-uplink/{leaseId}/frame?afterSequence=41
Authorization: Bearer <ai-service-token>
X-Browser-Frame-Reader-Secret: <assigned-reader-secret>
```

The three IDs are UUIDs. The optional cursor defaults to zero and must be a
nonnegative safe integer. The scoped reader secret is provided through trusted
supervision and is never included in a URL or browser response.

- `200` returns one JSON `CameraMediaFrame`. The response has `Cache-Control: no-store`.
- `204` carries no body. This covers no newer frame, an inactive or stale source,
  or an unavailable grant. Retry only within the worker's assigned lease and
  bounded backoff. A newer capture lease requires its own grant.
- `401` indicates the service credential or the required reader header is
  missing or malformed. `400` indicates an invalid ID or cursor.

This read protocol provides capture input. It does not issue an AI
assignment or authorize PPE or Zone event delivery.

Apply the browser reader assignment migration after the frame transport
migration and before starting an assigned reader. The migration adds read
metadata without recreating the capture table or clearing existing frames.
Rollback refuses to remove the reader metadata once a browser generation
has recorded its reader binding.

The generation records the reader digest atomically at issuance. That binding is
immutable, including transitions to NULL, so a browser generation cannot be
reclassified as a physical source by changing its reader digest. Supersession and
revocation still use the existing generation lifecycle. The reader lease itself
remains renewable and independently revocable.

The included operator supervisor is an isolated PostgreSQL 5433 prototype.
It does not automatically enroll newly registered cameras or provide a production
worker service. Production use requires reviewed assignment authority, target-host
lifecycle and configuration/admission/recovery integration; frame preview alone
is not evidence that those are enabled.
