# Controlled local demo runtime

This controller starts the local SmartSite application and the companion `smartsite-ai` processes
without opening extra console windows. It records child PIDs plus creation-time/command fingerprints,
the named source profile, safe endpoints and log paths under the configured data directory. Camera
credentials and the Backend service token are read from local files outside Git. The controller passes
them to the Backend and AI processes through their runtime environments. The Web build uses the
Backend's Site-scoped camera endpoints.

## Local files

Copy [`scripts/smartsite-runtime.config.example.json`](../../scripts/smartsite-runtime.config.example.json)
outside the repository and replace every example path with an absolute local path. The controller
accepts three named sources: `mp4`, `laptop`, and `tapo`. A source argument can never be an RTSP URL.

The Backend credential file has this local-only form:

```text
Token: <local-backend-service-token>
```

The Tapo credential file is read only for the `tapo` profile:

```text
Username: <camera-account-username>
Password: <camera-account-password>
Host: <camera-lan-address>
Stream: stream1
```

The Tapo manifest must reference an environment variable instead of containing an RTSP URI:

```json
{
  "source": {
    "kind": "env",
    "name": "SMARTSITE_AI_CAMERA_TAPO_SOURCE"
  }
}
```

## Commands

Run from the `smartsite` repository. Use `--build` after application code or container inputs change.
Normal later starts can reuse the existing images.

```powershell
pnpm demo:runtime -- start --source mp4 --build --config D:\SmartSiteData\runtime\control.json
pnpm demo:runtime -- status --config D:\SmartSiteData\runtime\control.json
pnpm demo:runtime -- stop --config D:\SmartSiteData\runtime\control.json
```

Use `laptop` for camera device `0`, or `tapo` after the workstation and camera are reachable on the
same LAN. Starting the same live profile twice is idempotent. Starting a different profile while a
runtime is live fails and requires an explicit `stop` first.
If startup cleanup fails, the controller preserves a `cleanup-required` state and requires `stop`
before another start.

`status` distinguishes process state from HTTP health. AI API readiness confirms FastAPI startup.
For camera acceptance, separately verify a fresh frame and the matching analysis in the authorized
Backend preview. A finite MP4 worker normally exits at EOF. Running `start --source mp4` again starts
the configured replay profile without restarting the healthy API.

Worker logs for non-credentialed MP4/laptop sources are written under `<dataRoot>/control/logs`. API
output is discarded because Uvicorn WebSocket access logs include the local credential in the URL. Operator
output is scrubbed for RTSP credentials, Bearer headers, tokens and passwords. Tapo AI child output
is discarded because native OpenCV/FFmpeg diagnostics cannot be guaranteed to redact an RTSP URI.
Use the credential-safe source probe and controller health output for that profile. `stop` terminates
only the PIDs recorded by this controller, then runs Compose `down` without `-v`, so the local
PostgreSQL volume and evidence remain intact.

## Before a local MF05/MF06 demo

Use the same config and expected profile as the controller. This command reads local controller state and probes loopback endpoints only. It does not start, stop, rebuild or switch the selected source.

```powershell
pnpm demo:runtime -- preflight --source tapo --config D:\SmartSiteData\runtime\control.json
```

Use `mp4` for a recorded rehearsal or `laptop` for the webcam. A nonzero exit blocks the infrastructure check. Check the named blockers with `status` before restarting anything.

| Blocker                           | Check                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `controller`, `source`            | Confirm the running instance matches this worktree, configured URLs and selected profile. |
| `aiApiProcess`, `aiSourceProcess` | Verify the recorded processes still match. Replay may have reached EOF.                   |
| `backend`, `web`, `aiApi`         | Inspect local readiness. Redirects and non-loopback endpoints fail this check.            |

The controller compares the launch configuration with the selected source manifest, camera configuration, model spec and local paths. A missing, changed or unreadable input, or state saved before fingerprint support, blocks preflight. Restore the original files or stop and start the local controller when it is safe to interrupt the demo. The fingerprint covers JSON inputs and paths, including the backend credential path and the camera credential path for Tapo. It excludes credential contents, model weights and media bytes. Stop and start the demo after rotating credentials in place. A different repository or endpoint also requires a fresh start.

Both the demo configuration and the selected manifest must specify matching nonblank strings for `cameraId`, `cameraExternalId` and `ppeRegionId` before startup or preflight. Missing values on both sides cannot identify a camera.

A successful HTTP code alone does not pass. The check expects the SmartSite Web shell, Backend readiness with the database up, and AI API readiness. It rejects response bodies larger than 64 KiB. The AI API can be ready while inference is unavailable. The check probes all three endpoints in parallel, then verifies distinct API and source processes. If the controller state changes during probing, wait for the restart to finish and rerun preflight.

Exit zero verifies infrastructure only. Before showing a live feed, record the revision, source, Site and time window and check the following with local test accounts.

1. Manager and Safety see the same camera with advancing frame times. Check both during a worker renewal. A frozen last frame fails.
2. With AI temporarily unavailable, video should advance without stale boxes. After recovery confirm overlays match the person and frame.
3. Switch tabs after a failed save. Resume the draft, retry and verify the applied configuration version. Preserve a pending state until the worker confirms.
4. In a test region, check that deny-all alerts Safety without Face. In a permission region, an unknown entrant alerts without a name. Authorized entry must still allow a missing-PPE alert.
5. Verify that a different Site cannot see the event. Stop the demo with the original config and check that the tracked processes have exited.

Record an unavailable or untested step explicitly. A replay does not establish live camera continuity.

## Limitations

PPE and Zone load camera previews through the Backend. Configure a scoped preview for the selected
camera before using those pages to verify the feed. An authorized operator client can use the
standalone MP4 diagnostic WebSocket for a separate preview.
The local timeline is a separately labeled fallback. Alert review loads retained evidence through
the Backend. The controller excludes the Backend ingestion URL from the standalone preview API so
that a diagnostic view cannot deliver business events.

- The local Compose profile is a demonstration environment, not a production deployment.
- A Tapo source cannot be claimed live until the source probe succeeds on the current network.
- The controller gives exclusive laptop/Tapo sources to the durable worker. Use the Backend-scoped
  media path for monitoring. Keep AI service credentials in runtime configuration.

## Safety overview/checklists

Luồng Safety dùng stack hiện có và root .env khi chạy Compose trực tiếp. Apply migration `SafetyChecklists1792195200000` trước khi triển khai Backend, sau đó Web; không bật synchronize. Migration bổ sung 5 bảng checklist và mở rộng evidence, audit, notification. Rollback bị chặn khi còn dữ liệu checklist, để tránh mất lịch sử.

- Safety mở **Safety Operations → Overview**, chọn Site/ngày/nhà thầu/đội và xem lịch dự kiến, Zone/camera đang liên kết, cảnh báo và tình trạng checklist. **View related alerts** / **View checklists for this date** giữ đúng ngữ cảnh đội/ngày.
- Safety dùng **Assign checklist** hoặc **New checklist** để chọn nhóm, Zone, công việc, khoảng giờ, đại diện và tiêu chí. Tiêu chí đã giao không sửa; cần đổi thì hủy hồ sơ chưa hoàn tất và giao lại.
- Đại diện được phân công theo Site/nhà thầu dùng **Start checklist → Submit checklist**. Safety dùng **Record checklist** hoặc **Request update**; mỗi lần nộp giữ kết quả và minh chứng riêng. Checklist đã ghi nhận vẫn giữ các mục Fail và không tự cấp phép/chặn lịch, chấm công hoặc vào cửa.
- Từ mục Fail đã ghi nhận, Safety dùng **Create incident**, xác minh trách nhiệm rồi bàn giao bằng luồng Incident hiện có. Notification dùng chung inbox; account đại diện cần contractor_representative_assignment theo đúng Site/nhà thầu, grant toàn cục không đủ.

Giới hạn file ở [Object storage](object-storage.md#checklist-evidence). Checklist không yêu cầu AI/video; Alerts từ video vẫn cần checkpoint/spec thật. Không dùng script seed local để ghi Neon.

### Phase 2: lịch tuần và ngữ cảnh an toàn

- Trong **Overview**, chọn **Day / Week**, **Today** hoặc chuyển tuần; tuần bắt đầu thứ Hai. Chọn ô đội/ngày để xem công việc và lịch tương ứng. Ca qua đêm vẫn thuộc ngày lịch nguồn, có ngày kết thúc rõ ràng.
- Desktop dùng danh sách đội bên trái, chi tiết bên phải; màn hình nhỏ chọn đội rồi dùng **Back**. **View related alerts**, **View checklists for this date** và đường quay lại giữ lựa chọn Overview. Đổi Site/account bỏ ngữ cảnh cũ.
- **Zones and cameras** hiển thị đội cùng Zone, cấu hình camera và bộ đếm theo ngày. **Alert evidence** là ảnh cảnh báo có thời điểm, không phải live. Active chỉ là trạng thái cấu hình. Manager xem tổng hợp; ảnh tiếp tục yêu cầu quyền Alerts của Safety/Admin. Không có file thì hiển thị unavailable.
- **Assign checklist** gợi ý đúng khung giờ lịch nếu chỉ có một khung; nếu nhiều khung phải chọn, không có lịch phải nhập giờ. Safety chỉnh mẫu gợi ý theo công việc trước khi giao; mẫu không phải bộ tiêu chuẩn đã chứng nhận.
- Tiến độ và thời điểm nộp được tách riêng. Lần đầu nộp trước/sau giờ bắt đầu khác với lần bổ sung; pending review là đang chờ Safety. Fail đã ghi nhận có thể mở Incident, theo dõi trạng thái đóng/mở lại; đóng Incident không đổi Fail thành Pass.

**Demo nhanh:** Safety chọn DEMO-ATLD-VI, ngày 14/10/2026 → Week → ô đội Sơn ngày 14 → xem công việc, Zone/camera → mở checklist MẪU 05 để xem PNG/PDF → quay lại Overview. Đội Điện có MẪU 06 còn Fail và Incident MẪU 07. Các cảnh báo mẫu không có frame camera thật nên không có ảnh camera thay thế. Bộ dữ liệu mẫu được giữ nguyên.

**Kiểm chứng Phase 2 — 14/10/2026:** frozen install và peers đạt; pnpm check đạt (Web 436, Backend unit 293, contract 80, client 54, scripts 24); Mobile dependency check đạt. PostgreSQL test riêng: toàn suite 140 đạt, lượt cuối hai suite checklist/workflow 20/20 đạt sau bổ sung assertions ca qua đêm/camera. Compose build/readiness đạt. Browser 1280×800, 768 và 390 không tràn ngang; tuần/đường quay lại, nhập giờ theo lịch hoặc để trống khi không có lịch, PNG/PDF R2 và Escape được kiểm tra. Safety/Manager smoke đọc tuần, đội, thời điểm nộp và file private đạt; Manager không nhận reference ảnh Alert. Session kiểm tra đã thu hồi, không tạo hồ sơ/object mới. Ảnh camera thật chưa smoke vì demo không có frame; build Web còn cảnh báo bundle lớn. Phase 2 không đổi schema/MF03–MF07, không merge main.

Bổ sung UI checklist: sửa lệch Refresh 16px do spacing của card trong hàng flex; rút mô tả và thu gọn tiêu chí đã có báo cáo. Lint, 32 test Web liên quan và Compose build/readiness đạt; kiểm tra desktop 1280×800/mobile 390, lọc Submitted → Refresh giữ đúng 1 hồ sơ, tiêu chí mở/đóng bằng bàn phím và không có console error. API/backend Phase 2 triển khai trước Web; không có migration mới.

Điều hướng checklist: thông báo khác Site mở đúng hồ sơ đích. Đổi hồ sơ hoặc ngữ cảnh đội/ngày đóng biểu mẫu cũ; phản hồi từ lần gửi trước không đổi hồ sơ mới đang xem. Đổi ngôn ngữ vẫn giữ nội dung đang nhập. Rời biểu mẫu không hoàn tác báo cáo đã được Backend ghi nhận; quay lại hồ sơ và Refresh để đối chiếu kết quả.

Ngữ cảnh đội của Alert dùng cùng điều kiện với Overview: participation phải active, khoảng quyền được xét tại thời điểm cảnh báo và loại quyền hết hạn hoặc đã thu hồi tại thời điểm đó. Thu hồi quyền sau thời điểm cảnh báo vẫn giữ ngữ cảnh hợp lệ trước đó. Không đổi schema hoặc contract API.
