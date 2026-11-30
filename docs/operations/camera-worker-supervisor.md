# Bounded local worker supervisor prototype

This page describes the explicit local CLI prototype. The separate
`CameraBrowserWorkerRuntime` provider is registered in `CamerasModule` for
automatic browser-camera dispatch, gated by browser uplink/source activation
settings and validated trusted hosts. Its operator setup and protocol pairing
are documented in [camera source setup](../camera-source-setup.md) and the
[private browser control contract](../../contracts/docs/browser-worker-control.md).
It discovers fresh authorized capture metadata, keeps at most four owned cameras,
and confirms remote stop before retiring a generation. The AI host's browser
process capacity is independently bounded by its approved private port pool.
Unknown ownership remains fenced; automatic dispatch is not proof of model or
business alert readiness.

This is trusted Backend/operator source, not an enabled application service or a production reconnect claim. Importing the modules starts nothing. The prototype accepts only explicit camera allowlists, a private credential directory, one retained outbox, and `127.0.0.1:5433/smartsite_test/<private-schema>`. It refuses public/unknown schemas through the existing issuer. No HTTP enrollment, business-user provisioning, migrations, roles or model adoption are introduced.

The operator composes `operatorSupervisorPorts(reviewedRuntime, issuerEnvironment)` with `superviseCameraWorker(options, ports, abortSignal)`. Only the trusted parent receives database configuration. The child receives the existing explicit worker-environment allowlist; its fixed command is `python -I -B -m smartsite_ai.tools.run_camera_runtime` with manifest, fresh credential file, expected Camera and unchanged outbox arguments. Shell execution is disabled and Windows windows are hidden. The Python environment must actually provide the reviewed runtime in isolated mode; PYTHONPATH is deliberately not inherited.

## Ownership and replacement

- Default bootstrap calls the internal unowned-camera issuer, which locks the Camera and refuses any current or unsuperseded generation, including expired-current and revoked-unsuperseded records. Concurrent implicit cold starts have one committed winner; a fresh parent cannot silently displace an existing owner. The separate manual operator CLI retains its existing explicit provisioning/recovery semantics.
- After reconciling and stopping the prior owner, a trusted operator may supply `initialExpectedGenerationId` in supervisor options. The first issuance then uses the same exact-current guarded renewal as later replacements. It still rejects revoked, stale or inactive ownership; never infer this option from a worker or auto-enable it after reboot. Invalid/empty/null initial conditions are rejected before issuance.
- The in-process guard and database issuance condition do not prove that an old physical process or another host has stopped. Cross-host resource fencing and orphan reconciliation remain release gates; operator reconciliation must precede an explicit takeover.
- Each replacement waits for the exact owned child's exit. The parent remembers the generation ID returned only after confirmed issuer transaction completion, never parses worker stdout, and passes `--expected-current-generation` on every replacement.
- `renewCameraWorkerGeneration` checks the exact current, non-revoked, non-superseded owner and active Camera under the same Camera lock used by admission/revocation. It then selects the route from Backend state under that lock: tracked uses the existing trusted source transition; NULL/LEGACY uses the existing ordinary guard. Schemas without tracked storage remain supported. Expired-but-still-current ownership permits a new credential, never reactivation of the old one. A revoked owner is never automatically recovered.
- Source transitions end technical continuity/collection; they do not resolve business findings, fabricate Zone EXIT, reset read revisions or discard raw evidence. The separate explicit manual recovery command remains an operator decision.
- Generation/session IDs and credential filenames must be fresh. The outbox path is held constant; no session claims or pending evidence are reset/copied/deleted by this module. Retention does not prove that expired-generation pending rows can be sent as current evidence; old-generation admission/review rules still apply.
- Recovery checks the same manifest bytes before each launch. Executable/manifest/cwd/credential paths must remain real, absolute paths. Operators still need protected directories/ACLs to prevent concurrent mutation between checks and use.

## Stop and failure behavior

At most three starts are permitted per prototype run, with bounded backoff. Lease budget starts before issuance; the child is bounded by both this monotonic deadline and the returned database expiry. Cancellation, lease expiry or an in-process trusted source-gap signal stops and awaits the owned child. Windows termination is reported FORCED; POSIX attempts SIGINT before a bounded SIGKILL fallback. No arbitrary PID is selected or killed.

In physical-source mode, a failed or ambiguous issue/launch/cleanup latches process-local ownership and requires reconciliation instead of blindly retrying. Keep the private artifact for investigation; file existence does not prove commit. `CANCELLED` and `EXHAUSTED` describe lifecycle only. No return value asserts READY: readiness still requires the actual bound configuration ACK and first frame. A source-gap signal is an optional trusted in-process seam, not a new remote worker-control protocol.

The browser-capture mode waits for a different capture session after a confirmed
pre-spawn failure, including expiry before launch. It first revokes the committed
generation and reports the wait to the operator. A failure to confirm issuance or
revocation stops the supervisor. The current browser capture can still provide
raw video while the previous attempt is fenced.

After an already-started browser worker is confirmed stopped, the same supervisor
can replace it within the same capture session. The Backend fences the exact retired
owner and claims a fresh reader bound to frames strictly after the current capture
sequence. The viewer retains the capture session and image. Backend route transition
rules still end tracker continuity, and same-person alert continuity across a full
worker restart is a separate acceptance test.

## Remaining release gates

Cross-process/host ownership, host-reboot orphan reconciliation, native-driver deadlines, private Windows ACL verification, packaged-runtime provenance, target runtime activation, real ACK/first-frame readiness, draining retained old-generation rows, physical camera/RTSP smoothness and model quality/shadow/canary/rollback remain separate acceptance work. This prototype is not installed as a service and is not registered in AppModule or website startup.
